#!/usr/bin/env python3
"""Select iOS coverage (full, smoke or skip) and whether backend tests run, without path-filtered checks."""
import argparse
import re
import subprocess


def select_suite(event, paths=()):
    if event in ('schedule', 'workflow_dispatch'):
        return 'full'
    if event not in ('pull_request', 'push'):
        raise ValueError('Unsupported CI event: ' + event)

    # The listed native-verifier, partition and packaging files exercise the
    # full matrix. Workflow/setup and selection-policy changes use targeted
    # contract tests plus smoke. The semantic contract pins the full matrix
    # and device commands; independent review covers intentional policy edits.
    # Do not infer coverage from changed lines.
    verification_paths = {
        'scripts/verify-ios.sh', 'scripts/ios_sources.py',
        'test/verify-ios.test.py',
        'test/app-store-packaging.test.py',
        'ios/project.yml', 'ios/project-app-store.yml',
        'ios/Dependencies/verify_app_store_project.py',
        'ios/Dependencies/prepare_simulator_plist.py',
        'ios/TresFort/Info.plist', 'ios/TresFort/TresFort.entitlements',
        'ios/TresFortWidgets/Info.plist',
        'ios/TresFortWidgets/TresFortWidgets.entitlements',
    }
    if any(path in verification_paths or path.startswith('.github/ios-tests/')
           for path in paths):
        return 'full'

    def unrelated(path):
        return (
            # The iOS build copies only ios/; the backend, web app, marketing
            # site, Claude plugin and Android app are never compiled or tested
            # by the iOS jobs.
            path.startswith(('src/', 'migrations/', 'docs/', 'web/', 'website/', 'plugins/', 'android/'))
            or (path.startswith('test/') and path.endswith('.test.ts'))
            or path in ('README.md', 'AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'tsconfig.json',
                        'vitest.config.ts', 'wrangler.jsonc')
        )

    # Unknown paths run iOS. Renames are passed as deletion + addition, so
    # moving a file out of ios/ cannot accidentally skip its verification.
    return 'skip' if all(unrelated(path) for path in paths) else 'smoke'


def select_backend(event, paths=()):
    """Backend tests run unless every changed path is documentation or Android-only."""
    if event in ('schedule', 'workflow_dispatch'):
        return 'run'
    if event not in ('pull_request', 'push'):
        raise ValueError('Unsupported CI event: ' + event)
    # The plan graph check still validates docs/plans on every run, and the
    # Android job builds and tests android/. Nothing the backend jobs build or
    # test reads Markdown, docs/, or android/.
    def unrelated(path):
        return path.startswith(('docs/', 'android/')) or path.endswith('.md')
    return 'skip' if paths and all(unrelated(path) for path in paths) else 'run'


def suite_for_checkout(event, before=None, select=select_suite):
    if event in ('schedule', 'workflow_dispatch'):
        return select(event)
    if event == 'pull_request':
        # checkout uses GitHub's tested merge commit; its first parent is base.
        base = 'HEAD^1'
    elif event == 'push':
        if before is None or re.fullmatch(r'[0-9a-f]{40}', before) is None:
            raise ValueError('Push CI requires the before commit SHA')
        if before == '0' * 40:
            return select(event, ['<new branch>'])
        base = before
    else:
        raise ValueError('Unsupported CI event: ' + event)
    # A missing base or failed diff raises: never interpret it as no changes.
    changed = subprocess.check_output(
        ['git', 'diff', '--no-renames', '--name-only', '-z', base, 'HEAD'],
    )
    paths = changed.decode('utf-8', errors='surrogateescape').split('\0')
    return select(event, [path for path in paths if path])


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--event', required=True)
    parser.add_argument('--before')
    parser.add_argument('--target', choices=['ios', 'backend'], default='ios')
    args = parser.parse_args()
    select = select_backend if args.target == 'backend' else select_suite
    print(suite_for_checkout(args.event, args.before, select))
