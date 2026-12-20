/** Shared queue scope; callers choose the private fields appropriate to their view.
 *  Parameters: current meeting ID, authorized ward ID. The meeting controls
 *  eligibility, not which actions the ward owns.
 */
export const OPEN_MEMBERSHIP_ORDINANCES_FOR_MEETING = `
  FROM meeting_membership_ordinance a
  JOIN meeting route_meeting ON route_meeting.ward_id = a.ward_id AND route_meeting.id = $1::uuid
 WHERE a.ward_id = $2::uuid AND a.status <> 'completed'
   AND route_meeting.meeting_type NOT IN ('STAKE_CONFERENCE', 'GENERAL_CONFERENCE')
   AND (route_meeting.meeting_type <> 'SACRAMENT' OR a.priesthood_office IS NULL OR a.priesthood_office NOT IN ('ELDER', 'HIGH_PRIEST'))
 ORDER BY a.created_at ASC`;