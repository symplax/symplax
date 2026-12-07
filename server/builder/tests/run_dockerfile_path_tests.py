#!/usr/bin/env python3
"""
Where the Dockerfile is, versus what the build can see.

ROOT_PATH used to mean both at once, so a monorepo Dockerfile under frontend/
that copied from backend/shared could not be built at all: pointing ROOT_PATH
at frontend/ to find the Dockerfile also shrank the context to frontend/, and
every path inside it resolved under the wrong directory. The build died on
"/frontend: not found" with nothing to suggest the context was the problem.

Like the detector suite, the shell under test is extracted from
`buildspec.codebuild.yml` rather than copied here. A copy would pass while
production did something else, which is the failure this repo has already had.

`log` and `fail` are stubbed because the real ones post build status back to
the API; everything between them is the shipping code.

    python3 run_dockerfile_path_tests.py
"""
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
BUILDSPEC = os.path.join(HERE, '..', 'buildspec.codebuild.yml')

passed = 0
failures = []


def check(name: str, condition: bool, detail: str = '') -> None:
    global passed
    if condition:
        passed += 1
        print(f'ok    {name}')
    else:
        failures.append(name)
        print(f'FAIL  {name}' + (f'\n        {detail}' if detail else ''))


def extract_block() -> str:
    """Pull the DOCKERFILE_PATH block out of the buildspec, exactly as it ships."""
    try:
        import yaml
    except ImportError:
        sys.exit('PyYAML is needed: pip install pyyaml')

    with open(BUILDSPEC) as f:
        script = yaml.safe_load(f)['phases']['build']['commands'][0]

    lines = script.split('\n')
    try:
        start = next(i for i, l in enumerate(lines) if 'if [ -n "${DOCKERFILE_PATH:-}" ]; then' in l)
    except StopIteration:
        sys.exit('FAIL: the DOCKERFILE_PATH block is gone from the buildspec')
    end = next(i for i in range(start + 1, len(lines)) if lines[i].strip() == 'fi')
    return '\n'.join(lines[start:end + 1])


BLOCK = extract_block()

# `set -uo pipefail` is what the buildspec itself opens with, and it is load
# bearing here: there is no `-e`, so a command that fails mid-block does NOT
# stop the build. An earlier version of this file omitted it and every case
# passed with the `-ef` guard deleted, because the failing `cp` was swallowed
# and the trailing `log` returned 0. The harness has to run under the same
# options as production or it tests a shell that does not exist.
#
# `fail` exits non-zero, which is the behaviour under test for a missing file.
PRELUDE = '''
set -uo pipefail
log()  { echo "LOG:$1"; }
fail() { echo "FAIL:$1"; exit 1; }
'''


def run(layout: dict, dockerfile_path: str, context: str = '') -> tuple:
    """Build a fake repo, run the block in it, return (exit code, output, context Dockerfile)."""
    with tempfile.TemporaryDirectory() as tmp:
        for path, body in layout.items():
            full = os.path.join(tmp, path)
            os.makedirs(os.path.dirname(full), exist_ok=True)
            with open(full, 'w') as f:
                f.write(body)

        workdir = os.path.join(tmp, context) if context else tmp
        os.makedirs(workdir, exist_ok=True)

        env = dict(os.environ, REPO_ROOT=tmp, DOCKERFILE_PATH=dockerfile_path)
        proc = subprocess.run(
            ['bash', '-c', PRELUDE + BLOCK],
            cwd=workdir, env=env, capture_output=True, text=True,
        )
        landed = os.path.join(workdir, 'Dockerfile')
        content = open(landed).read() if os.path.exists(landed) else None
        return proc.returncode, proc.stdout + proc.stderr, content


MONOREPO = {
    'frontend/Dockerfile': 'FROM node:20\nCOPY frontend frontend\n',
    'frontend/package.json': '{}',
    'backend/shared/package.json': '{}',
}


def main() -> None:
    # The case that prompted all this: the Dockerfile is in a subdirectory and
    # needs the repository root as its context.
    code, out, df = run(MONOREPO, 'frontend/Dockerfile')
    check('monorepo: a subdirectory Dockerfile is used with the repo root as context',
          code == 0 and df is not None and 'COPY frontend frontend' in df, out)
    check('monorepo: and says which one it used', 'LOG:Using the Dockerfile at frontend/Dockerfile' in out, out)

    # Unset is every app that worked before this existed. The block must not
    # run at all, or it would invent a Dockerfile where detection should run.
    code, out, df = run(MONOREPO, '')
    check('unset: nothing happens, so language detection still gets its turn',
          code == 0 and df is None and out.strip() == '', out)

    # A wrong path has to fail loudly. Falling through would hand the build to
    # the detector, which would generate a Dockerfile and build the wrong
    # thing successfully, the worst outcome available.
    code, out, df = run(MONOREPO, 'frontend/Dockerfile.missing')
    check('missing: a path that is not there fails the build', code != 0, out)
    check('missing: and names the setting to go fix',
          'Dockerfile path' in out and 'frontend/Dockerfile.missing' in out, out)

    # cp refuses to copy a file onto itself, exiting 1 on both BSD and GNU.
    # Asserted on the error text rather than the exit code on purpose: the
    # buildspec runs without `set -e`, so a failing cp would not fail the
    # build, it would just spray "are the same file" into a customer's build
    # log for the most ordinary configuration there is.
    code, out, df = run({'Dockerfile': 'FROM scratch\n'}, 'Dockerfile')
    check('same file: pointing at the context\'s own Dockerfile copies nothing',
          'same file' not in out and 'identical' not in out, out)
    check('same file: and leaves it intact', code == 0 and df == 'FROM scratch\n', out)

    # A context deeper than the repo root, with the Dockerfile above it.
    code, out, df = run(MONOREPO, 'frontend/Dockerfile', context='backend')
    check('context: the Dockerfile lands in the build context, wherever that is',
          code == 0 and df is not None and 'COPY frontend frontend' in df, out)

    # An existing Dockerfile in the context must lose to the explicit setting,
    # otherwise the field would silently do nothing.
    code, out, df = run({**MONOREPO, 'Dockerfile': 'FROM wrong\n'}, 'frontend/Dockerfile')
    check('override: an explicit path beats a Dockerfile sitting in the context',
          code == 0 and df is not None and 'FROM wrong' not in df, out)

    print(f'\n{passed} passed, {len(failures)} failed')
    if failures:
        sys.exit(1)


if __name__ == '__main__':
    main()
