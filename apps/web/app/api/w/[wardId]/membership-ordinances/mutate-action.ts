import { NextResponse } from 'next/server';
import { z } from 'zod';

import { recordAuditEvent } from '@/src/audit/service';
import { auth } from '@/src/auth/auth';
import { canManageMeetings } from '@/src/auth/roles';
import { pool } from '@/src/db/client';
import { setDbContext } from '@/src/db/context';
import { enqueueOutboxNotificationJob } from '@/src/notifications/queue';
import { enqueueNotificationOutboxEvent, insertNotificationOutboxEvent } from '@/src/notifications/outbox';
import {
  isWardSacramentPriesthoodActionAllowed,
  validateMembershipOrdinanceTransition,
  type PriesthoodOffice
} from '@/src/church-actions/membership-ordinance';
import { isWardModuleEnabled, isWardModuleEnabledInTransaction } from '@/src/modules/service';
import { persistMembershipOrdinanceLcrFollowUp } from '@/src/church-actions/membership-ordinance-follow-up-persistence';

// Old clients still address the original meeting; the ward route does not.
const legacyMeetingScope = `($3::uuid IS NULL OR (a.meeting_id = $3::uuid AND EXISTS (
  SELECT 1 FROM meeting m WHERE m.id = $3::uuid AND m.ward_id = a.ward_id
    AND m.meeting_type NOT IN ('STAKE_CONFERENCE', 'GENERAL_CONFERENCE')
)))`;

export async function updateMembershipOrdinance(request: Request, wardId: string, actionId: string, legacyMeetingId: string | null = null) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401 });
  if (
    !(await isWardModuleEnabled(wardId, session.user.id, 'membership-ordinances')) ||
    !canManageMeetings({ roles: session.user.roles, activeWardId: session.activeWardId }, wardId)
  ) {
    return NextResponse.json({ error: 'Forbidden', code: 'FORBIDDEN' }, { status: 403 });
  }
  const body = (await request.json().catch(() => null)) as {
    status?: unknown;
    officialRecordUpdatedBy?: unknown;
    handoffDate?: unknown;
    officialSystemReferenceUrl?: unknown;
    announcementMeetingId?: unknown;
  } | null;
  const status = body?.status;
  if (
    status !== 'announced' &&
    status !== 'completed' &&
    status !== 'lcr_completed' &&
    status !== 'interview_completed' &&
    status !== 'official_record_started' &&
    status !== 'official_record_completed' &&
    status !== 'certificate_delivered'
  )
    return NextResponse.json({ error: 'Invalid status.', code: 'INVALID_INPUT' }, { status: 400 });

  const announcementContext = z.string().uuid().optional().safeParse(body?.announcementMeetingId);
  if (!announcementContext.success || (announcementContext.data && (status !== 'announced' || legacyMeetingId))) {
    return NextResponse.json({ error: 'Invalid announcement meeting.', code: 'INVALID_INPUT' }, { status: 400 });
  }
  const meetingId = legacyMeetingId ?? announcementContext.data ?? null;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setDbContext(client, { userId: session.user.id, wardId });
    if (!(await isWardModuleEnabledInTransaction(client, wardId, 'membership-ordinances'))) {
      await client.query('ROLLBACK');
      return NextResponse.json({ error: 'Forbidden', code: 'FORBIDDEN' }, { status: 403 });
    }
    const announcementMeeting = announcementContext.data
      ? await client.query(
          `SELECT meeting_type FROM meeting WHERE id = $1::uuid AND ward_id = $2::uuid
             AND meeting_type NOT IN ('STAKE_CONFERENCE', 'GENERAL_CONFERENCE') FOR SHARE`,
          [announcementContext.data, wardId]
        )
      : null;
    if (announcementMeeting && !announcementMeeting.rowCount) {
      await client.query('ROLLBACK');
      return NextResponse.json({ error: 'Meeting not found.', code: 'NOT_FOUND' }, { status: 404 });
    }
    const current = await client.query(
      `SELECT a.status, a.interview_status, a.lcr_follow_up_status, a.record_form_needed, a.official_system_follow_up_status,
              a.member_name, a.action_type, a.priesthood_office, a.planned_date, a.details
         FROM meeting_membership_ordinance a
        WHERE a.id = $1::uuid AND a.ward_id = $2::uuid AND ${legacyMeetingScope}
        FOR UPDATE`,
      [actionId, wardId, legacyMeetingId]
    );
    if (!current.rowCount) {
      await client.query('ROLLBACK');
      return NextResponse.json({ error: 'Action not found.', code: 'NOT_FOUND' }, { status: 404 });
    }
    const currentState = current.rows[0] as {
      status: 'pending' | 'action_needed' | 'completed';
      interview_status: 'not_required' | 'needed' | 'scheduled' | 'completed';
      lcr_follow_up_status: 'not_applicable' | 'needed' | 'completed';
      record_form_needed: boolean;
      official_system_follow_up_status: 'not_started' | 'in_progress' | 'completed' | 'not_applicable';
      member_name: string;
      action_type: string;
      priesthood_office: PriesthoodOffice | null;
      planned_date: string | null;
      details: string | null;
    };
    if (
      announcementMeeting &&
      !isWardSacramentPriesthoodActionAllowed(announcementMeeting.rows[0].meeting_type, currentState.priesthood_office)
    ) {
      await client.query('ROLLBACK');
      return NextResponse.json({ error: 'Action is not eligible for this meeting.', code: 'STAKE_SCOPE_REQUIRED' }, { status: 422 });
    }
    const transitionError = validateMembershipOrdinanceTransition(
      {
        status: currentState.status,
        interviewStatus: currentState.interview_status,
        lcrFollowUpStatus: currentState.lcr_follow_up_status,
        recordFormNeeded: currentState.record_form_needed,
        officialSystemFollowUpStatus: currentState.official_system_follow_up_status
      },
      status
    );
    if (transitionError) {
      await client.query('ROLLBACK');
      return NextResponse.json({ error: transitionError, code: 'INVALID_TRANSITION' }, { status: 409 });
    }
    const result =
      status === 'announced'
        ? await client.query(
            `UPDATE meeting_membership_ordinance SET status = 'action_needed', announced_at = COALESCE(announced_at, now()), updated_at = now()
           WHERE id = $1::uuid AND ward_id = $2::uuid AND status = 'pending'
           RETURNING id, status, member_name, action_type, lcr_follow_up_status`,
            [actionId, wardId]
          )
        : status === 'completed'
          ? await client.query(
              `UPDATE meeting_membership_ordinance SET status = 'completed', completed_at = now(), completed_by_user_id = $1::uuid, updated_at = now()
             WHERE id = $2::uuid AND ward_id = $3::uuid AND status = 'action_needed'
             RETURNING id, status, member_name, action_type, lcr_follow_up_status`,
              [session.user.id, actionId, wardId]
            )
          : status === 'lcr_completed'
            ? await client.query(
                `UPDATE meeting_membership_ordinance SET lcr_follow_up_status = 'completed', lcr_updated_at = now(), updated_at = now()
               WHERE id = $1::uuid AND ward_id = $2::uuid AND status = 'completed' AND lcr_follow_up_status = 'needed'
               RETURNING id, status, member_name, action_type, lcr_follow_up_status`,
                [actionId, wardId]
              )
            : status === 'interview_completed'
              ? await client.query(
                  `UPDATE meeting_membership_ordinance SET interview_status = 'completed', updated_at = now()
               WHERE id = $1::uuid AND ward_id = $2::uuid AND interview_status IN ('needed', 'scheduled')
               RETURNING id, status, member_name, action_type, lcr_follow_up_status`,
                  [actionId, wardId]
                )
              : await client.query(
                  `UPDATE meeting_membership_ordinance
                    SET official_system_follow_up_status = $1::text,
                        official_record_updated_by = COALESCE($2::text, official_record_updated_by),
                        handoff_date = COALESCE($3::date, handoff_date),
                        official_system_reference_url = COALESCE($4::text, official_system_reference_url),
                        certificate_or_form_delivered = CASE WHEN $5::boolean THEN TRUE ELSE certificate_or_form_delivered END,
                        updated_at = now()
                  WHERE id = $6::uuid AND ward_id = $7::uuid
                  RETURNING id, status, member_name, action_type, lcr_follow_up_status`,
                  [
                    status === 'official_record_started' ? 'in_progress' : 'completed',
                    body?.officialRecordUpdatedBy ?? null,
                    body?.handoffDate ?? null,
                    body?.officialSystemReferenceUrl ?? null,
                    status === 'certificate_delivered',
                    actionId,
                    wardId
                  ]
                );
    if (!result.rowCount) {
      await client.query('ROLLBACK');
      return NextResponse.json({ error: 'Action not found or not in the expected state.', code: 'CONFLICT' }, { status: 409 });
    }
    let notificationEventOutboxId: string | null = null;
    const updatedAction = result.rows[0] as {
      id: string;
      member_name: string;
      action_type: string;
      lcr_follow_up_status: string;
    };
    if (
      status === 'completed' &&
      currentState.status === 'action_needed' &&
      currentState.lcr_follow_up_status === 'needed' &&
      (currentState.action_type === 'PRIESTHOOD_ORDINATION' || currentState.action_type === 'PRIESTHOOD_ADVANCEMENT')
    ) {
      await persistMembershipOrdinanceLcrFollowUp(client, {
        wardId,
        ordinanceId: actionId,
        memberName: currentState.member_name,
        actionType: currentState.action_type,
        priesthoodOffice: currentState.priesthood_office,
        plannedDate: currentState.planned_date,
        details: currentState.details
      });
    }
    if (status === 'announced' || (status === 'completed' && updatedAction.lcr_follow_up_status === 'needed')) {
      notificationEventOutboxId = await insertNotificationOutboxEvent(client, {
        wardId,
        aggregateType: 'membership_ordinance',
        aggregateId: actionId,
        eventType: status === 'announced' ? 'MEMBERSHIP_ORDINANCE_ACTION_NEEDED_REMINDER' : 'MEMBERSHIP_ORDINANCE_LCR_NEEDED_REMINDER',
        payload: {
          ...(meetingId ? { meetingId } : {}),
          memberName: updatedAction.member_name,
          action: updatedAction.action_type,
          subject: updatedAction.member_name
        }
      });
    }
    const auditAction =
      status === 'announced'
        ? 'MEMBERSHIP_ORDINANCE_ANNOUNCED'
        : status === 'completed'
          ? 'MEMBERSHIP_ORDINANCE_COMPLETED'
          : status === 'lcr_completed'
            ? 'MEMBERSHIP_ORDINANCE_LCR_UPDATED'
            : status === 'interview_completed'
              ? 'MEMBERSHIP_ORDINANCE_INTERVIEW_COMPLETED'
              : status === 'official_record_completed'
                ? 'MEMBERSHIP_ORDINANCE_OFFICIAL_RECORD_UPDATED'
                : status === 'certificate_delivered'
                  ? 'MEMBERSHIP_ORDINANCE_CERTIFICATE_DELIVERED'
                  : 'MEMBERSHIP_ORDINANCE_OFFICIAL_RECORD_HANDOFF_STARTED';
    const field =
      status === 'announced' || status === 'completed'
        ? 'status'
        : status === 'lcr_completed'
          ? 'lcr_follow_up_status'
          : status === 'interview_completed'
            ? 'interview_status'
            : 'official_system_follow_up_status';
    const newValue =
      status === 'announced'
        ? 'action_needed'
        : status === 'completed'
          ? 'completed'
          : status === 'lcr_completed'
            ? 'completed'
            : status === 'interview_completed'
              ? 'completed'
              : status === 'official_record_started'
                ? 'in_progress'
                : 'completed';
    await recordAuditEvent(client, {
      wardId,
      userId: session.user.id,
      actorName: session.user.name || session.user.email || null,
      actorRole: session.user.roles?.[0] || null,
      action: auditAction,
      entityType: 'membership_ordinance',
      entityId: actionId,
      changes: { [field]: { old: currentState[field as keyof typeof currentState], new: newValue } },
      previousState: currentState,
      details: { meetingId, actionId, memberName: updatedAction.member_name, actionType: updatedAction.action_type },
      source: 'manual_ui',
      severity: 'notice'
    });
    await client.query('COMMIT');
    enqueueNotificationOutboxEvent(enqueueOutboxNotificationJob, wardId, notificationEventOutboxId);
    return NextResponse.json({ action: result.rows[0] });
  } catch {
    await client.query('ROLLBACK');
    return NextResponse.json({ error: 'Failed to update membership or ordinance action.', code: 'INTERNAL_ERROR' }, { status: 500 });
  } finally {
    client.release();
  }
}

export async function deleteMembershipOrdinance(wardId: string, actionId: string, meetingId: string | null = null) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401 });
  if (!canManageMeetings({ roles: session.user.roles, activeWardId: session.activeWardId }, wardId))
    return NextResponse.json({ error: 'Forbidden', code: 'FORBIDDEN' }, { status: 403 });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setDbContext(client, { userId: session.user.id, wardId });
    if (!(await isWardModuleEnabledInTransaction(client, wardId, 'membership-ordinances'))) {
      await client.query('ROLLBACK');
      return NextResponse.json({ error: 'Forbidden', code: 'FORBIDDEN' }, { status: 403 });
    }
    const result = await client.query(
      `DELETE FROM meeting_membership_ordinance a
        WHERE a.id = $1::uuid AND a.ward_id = $2::uuid AND ${legacyMeetingScope}
        RETURNING a.id, a.member_name, a.action_type, a.status, a.interview_status, a.lcr_follow_up_status, a.official_system_follow_up_status`,
      [actionId, wardId, meetingId]
    );
    if (!result.rowCount) {
      await client.query('ROLLBACK');
      return NextResponse.json({ error: 'Action not found.', code: 'NOT_FOUND' }, { status: 404 });
    }
    const deletedAction = result.rows[0] as Record<string, unknown>;
    await recordAuditEvent(client, {
      wardId,
      userId: session.user.id,
      actorName: session.user.name || session.user.email || null,
      actorRole: session.user.roles?.[0] || null,
      action: 'MEMBERSHIP_ORDINANCE_DELETED',
      entityType: 'membership_ordinance',
      entityId: actionId,
      previousState: deletedAction,
      changes: { deleted: { old: false, new: true } },
      details: { meetingId, actionId, memberName: deletedAction.member_name, actionType: deletedAction.action_type },
      source: 'manual_ui',
      severity: 'notice'
    });
    await client.query('COMMIT');
    return NextResponse.json({ success: true });
  } catch {
    await client.query('ROLLBACK');
    return NextResponse.json({ error: 'Failed to remove action.', code: 'INTERNAL_ERROR' }, { status: 500 });
  } finally {
    client.release();
  }
}
