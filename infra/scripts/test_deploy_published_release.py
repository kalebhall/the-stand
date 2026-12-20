import importlib.util
from pathlib import Path
from unittest import TestCase
from unittest.mock import Mock, patch
import subprocess
import tempfile

spec = importlib.util.spec_from_file_location(
    'release_gate', Path(__file__).with_name('deploy-published-release.py')
)
assert spec is not None and spec.loader is not None
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)

AFTER = '2026-11-01T00:00:00Z'
PUBLISHED = '2026-11-02T00:00:00Z'
TAG = 'v2.4.0'
SHA = 'a' * 40
RELEASE = dict(id=123, published_at=PUBLISHED, tag_name=TAG, draft=False, prerelease=False)
RUN = dict(head_sha=SHA, event='push', head_branch=TAG, status='completed',
           conclusion='success', head_repository={'full_name': gate.REPO})


class ReleaseGateTest(TestCase):
    def test_stable_with_exact_tag_ci(self):
        get = Mock(side_effect=[RELEASE, {'sha': SHA}, {'status': 'ahead'},
                                {'workflow_runs': [RUN]}, RELEASE])
        self.assertEqual(gate.candidate(AFTER, get), (PUBLISHED, TAG, SHA))
        self.assertIn(f'branch={TAG}&head_sha={SHA}', get.call_args_list[3].args[0])

    def test_old_draft_and_prerelease_never_check_ci(self):
        for release in (dict(RELEASE, published_at=AFTER), dict(RELEASE, draft=True),
                        dict(RELEASE, prerelease=True)):
            with self.subTest(release=release):
                get = Mock(return_value=release)
                self.assertIsNone(gate.candidate(AFTER, get))
                get.assert_called_once_with('/releases/latest')

    def test_only_success_for_exact_repository_push_tag_and_sha(self):
        for runs in ([], [dict(RUN, status='in_progress')], [dict(RUN, conclusion='failure')],
                     [dict(RUN, head_sha='b' * 40)], [dict(RUN, head_branch='main')],
                     [dict(RUN, event='pull_request')],
                     [dict(RUN, head_repository={'full_name': 'fork/the-stand'})]):
            with self.subTest(runs=runs):
                get = Mock(side_effect=[RELEASE, {'sha': SHA}, {'status': 'identical'},
                                        {'workflow_runs': runs}])
                self.assertIsNone(gate.candidate(AFTER, get))

    def test_reject_divergent_release(self):
        get = Mock(side_effect=[RELEASE, {'sha': SHA}, {'status': 'diverged'}])
        with self.assertRaisesRegex(ValueError, 'not on main'):
            gate.candidate(AFTER, get)

    def test_release_changed_during_checks(self):
        get = Mock(side_effect=[RELEASE, {'sha': SHA}, {'status': 'ahead'},
                                {'workflow_runs': [RUN]}, dict(RELEASE, id=456)])
        self.assertIsNone(gate.candidate(AFTER, get))

    def test_deploy_and_state(self):
        with tempfile.TemporaryDirectory() as directory:
            state = Path(directory) / 'published-after'
            pending = state.with_name('pending')
            state.write_text(AFTER + '\n')
            with (patch.object(gate, 'STATE', state), patch.object(gate, 'candidate', return_value=(PUBLISHED, TAG, SHA)),
                  patch.object(gate.subprocess, 'run') as run, patch('sys.argv', ['gate', '--dry-run'])):
                gate.main()
                run.assert_not_called()
                self.assertEqual(state.read_text().strip(), AFTER)
                with patch('sys.argv', ['gate']):
                    with self.assertRaises(subprocess.CalledProcessError):
                        run.side_effect = subprocess.CalledProcessError(1, 'helper')
                        gate.main()
                    self.assertTrue(pending.exists())
                    self.assertEqual(state.read_text().strip(), AFTER)
                    with self.assertRaises(FileExistsError):
                        gate.main()
                    run.assert_called_once_with([gate.HELPER, 'release', TAG, SHA], check=True)
                    pending.unlink()
                    run.side_effect = None
                    gate.main()
                    self.assertFalse(pending.exists())
                    self.assertEqual(state.read_text().strip(), PUBLISHED)
