#!/usr/bin/env python3
"""
Run the language detector against every repo shape we know about.

The detector is extracted from `buildspec.codebuild.yml` rather than kept as a
copy here. That is the point: the buildspec is what actually builds customer
code, and a test that exercised a duplicate would pass while production did
something else. This repo has already been bitten by exactly that kind of
drift, which is why the buildspec moved to S3 in the first place.

No Docker and no network, so it runs in about a second and can sit in CI. It
checks the generated Dockerfile, not a real build; three of the four build bugs
users have reported were visible in the generated Dockerfile alone.

    python3 run_detector_tests.py            # all cases
    python3 run_detector_tests.py node       # only cases whose name matches
"""
import json
import os
import re
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
BUILDSPEC = os.path.join(HERE, '..', 'buildspec.codebuild.yml')

sys.path.insert(0, HERE)
from detector_cases import CASES  # noqa: E402


def extract_detector() -> str:
    """Pull the detector's Python out of the buildspec, exactly as it ships."""
    try:
        import yaml
    except ImportError:
        sys.exit('PyYAML is needed: pip install pyyaml')

    with open(BUILDSPEC) as f:
        script = yaml.safe_load(f)['phases']['build']['commands'][0]

    lines = script.split('\n')
    try:
        start = next(i for i, l in enumerate(lines) if 'python3 -I - . <<' in l)
        end = next(i for i in range(start, len(lines)) if lines[i] == 'PYEOF')
    except StopIteration:
        sys.exit('Could not find the detector heredoc in the buildspec.')
    return '\n'.join(lines[start + 1:end])


def run_case(detector_path: str, case: dict) -> list:
    """Build the fixture, run the detector, and return a list of failures."""
    failures = []
    with tempfile.TemporaryDirectory() as tmp:
        for path, content in case.get('files', {}).items():
            full = os.path.join(tmp, path)
            os.makedirs(os.path.dirname(full), exist_ok=True)
            with open(full, 'w') as f:
                f.write(content)

        env = {**os.environ, 'START_COMMAND': '', 'BUILD_COMMAND': ''}
        env.update(case.get('env', {}))

        proc = subprocess.run(
            [sys.executable, '-I', detector_path, '.'],
            cwd=tmp, env=env, capture_output=True, text=True, timeout=30,
        )
        detected = proc.stdout.strip()

        if case.get('expect_failure'):
            if proc.returncode == 0:
                failures.append('expected the detector to refuse this repo, it did not')
            return failures

        if proc.returncode != 0:
            return [f'detector exited {proc.returncode}: {(proc.stderr or detected).strip()[:160]}']

        dockerfile_path = os.path.join(tmp, 'Dockerfile')
        if not os.path.exists(dockerfile_path):
            return ['no Dockerfile was generated']
        dockerfile = open(dockerfile_path).read()

        m = re.search(r'(?m)^CMD (\[.*\])\s*$', dockerfile)
        cmd = ''
        if m:
            try:
                parts = json.loads(m.group(1))
                cmd = parts[2] if len(parts) == 3 and parts[0] in ('sh', 'bash') else ' '.join(parts)
            except Exception:
                cmd = m.group(1)

        if 'detected' in case and case['detected'] not in detected:
            failures.append(f'detected {detected!r}, wanted {case["detected"]!r}')
        if case.get('detected_contains') and case['detected_contains'] not in detected:
            failures.append(f'detected {detected!r}, wanted it to mention {case["detected_contains"]!r}')
        if 'cmd' in case and cmd != case['cmd']:
            failures.append(f'CMD was {cmd!r}, wanted exactly {case["cmd"]!r}')
        if case.get('cmd_contains') and case['cmd_contains'] not in cmd:
            failures.append(f'CMD was {cmd!r}, wanted it to contain {case["cmd_contains"]!r}')
        for bad in case.get('not_in_cmd', []):
            if bad in cmd:
                failures.append(f'CMD {cmd!r} still contains {bad!r}')
        for want in case.get('in_dockerfile', []):
            if want not in dockerfile:
                failures.append(f'Dockerfile is missing {want!r}')
        for bad in case.get('not_in_dockerfile', []):
            if bad in dockerfile:
                failures.append(f'Dockerfile unexpectedly contains {bad!r}')

    return failures


def main() -> int:
    pattern = sys.argv[1] if len(sys.argv) > 1 else ''
    cases = [c for c in CASES if pattern in c['name']]
    if not cases:
        print(f'No cases match {pattern!r}')
        return 1

    with tempfile.NamedTemporaryFile('w', suffix='.py', delete=False) as f:
        f.write(extract_detector())
        detector_path = f.name

    passed, failed = 0, []
    try:
        for case in cases:
            problems = run_case(detector_path, case)
            if problems:
                failed.append((case['name'], problems))
                print(f'FAIL  {case["name"]}')
                for p in problems:
                    print(f'        {p}')
            else:
                passed += 1
                print(f'ok    {case["name"]}')
    finally:
        os.unlink(detector_path)

    # Nothing in the builder may name an AWS account: the registry comes from where the build pushes.
    if not pattern:
        builder = os.path.abspath(os.path.join(HERE, '..'))
        named = []
        for root, dirs, files in os.walk(builder):
            dirs[:] = [d for d in dirs if d not in ('tests', '__pycache__', 'node_modules')]
            for name in files:
                try:
                    text = open(os.path.join(root, name), encoding='utf-8').read()
                except (UnicodeDecodeError, OSError):
                    continue
                if re.search(r'\b\d{12}\.dkr\.ecr\.', text):
                    named.append(os.path.relpath(os.path.join(root, name), builder))
        if named:
            failed.append(('the builder names no AWS account', named))
            print('FAIL  the builder names no AWS account')
            print(f'        {named}')
        else:
            passed += 1
            print('ok    the builder names no AWS account')

    print(f'\n{passed} passed, {len(failed)} failed, out of {len(cases) + (0 if pattern else 1)}')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
