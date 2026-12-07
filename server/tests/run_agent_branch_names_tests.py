"""
Each action the agent handles sets up the names it uses.

handle_action is one long if/elif over action types, so a variable set in one
branch is invisible to Python as a mistake in another: it is simply unbound at
run time. That is how app_rollback came to read app_domains, which only the
deploy branches set, and crashed at the nginx step after every swap. Nothing ran
a rollback, so nothing noticed.

This parses the agent as it lands on a server and checks, branch by branch, that
the per-action names are assigned before they are read.

    python3 tests/run_agent_branch_names_tests.py
"""
import ast, os, re, sys

import subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.join(HERE, '..')
# The agent exactly as it lands on a server: the template literal, evaluated.
rendered = subprocess.run(['npx', 'tsx', '-e', "process.stdout.write(require('./src/lib/agent-template').agentScript)"],
                          cwd=SERVER, capture_output=True, text=True)
if rendered.returncode != 0 or not rendered.stdout.startswith('#!'):
    print('FAIL  could not render the agent: ' + rendered.stderr[-300:]); sys.exit(1)
SRC = rendered.stdout

passed, failures = 0, []
def check(name, cond, detail=''):
    global passed
    if cond:
        passed += 1; print('ok    ' + name)
    else:
        failures.append(name); print('FAIL  ' + name + ('\n        ' + detail if detail else ''))

m = re.search(r"^def handle_action\(action\):.*?(?=^def |\Z)", SRC, re.S | re.M)
check('handle_action is in the agent', bool(m))
if not m:
    sys.exit(1)
try:
    import warnings
    warnings.simplefilter('ignore', SyntaxWarning)
    tree = ast.parse(m.group(0))
except SyntaxError as e:
    print('FAIL  handle_action does not parse: %s' % e); sys.exit(1)

# Names each action works out from its payload. Reading one in a branch that never
# set it is the bug this guards against.
PER_ACTION = {'app_domains', 'app_id', 'image_uri', 'app_port', 'domain', 'env_vars'}

def branches(node):
    """Yield (action type, body) for every `atype == '...'` branch."""
    for n in ast.walk(node):
        if isinstance(n, ast.If) and isinstance(n.test, ast.Compare) and isinstance(n.test.left, ast.Name) \
                and n.test.left.id == 'atype' and isinstance(n.test.comparators[0], ast.Constant):
            yield n.test.comparators[0].value, n.body

def first_use_before_assign(body, name):
    assigned_at, used_at = None, None
    for n in ast.walk(ast.Module(body=body, type_ignores=[])):
        if isinstance(n, ast.Name) and n.id == name:
            if isinstance(n.ctx, ast.Store):
                assigned_at = min(assigned_at or n.lineno, n.lineno)
            else:
                used_at = min(used_at or n.lineno, n.lineno)
    return used_at is not None and (assigned_at is None or used_at < assigned_at)

found = dict(branches(tree))
check('the deploy, rollback and domain actions are all found', {'app_pull_deploy', 'app_rollback', 'app_update_domain'} <= set(found), str(sorted(found)))
bad = [(t, n) for t, body in found.items() for n in PER_ACTION if first_use_before_assign(body, n)]
check('no action reads a per-action name it never set', not bad, ', '.join('%s uses %s' % b for b in bad))

print('\n%d passed, %d failed' % (passed, len(failures)))
sys.exit(1 if failures else 0)
