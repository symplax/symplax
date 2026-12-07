"""
A developer's file access, confined to the project folder, on real paths.

The Projects file explorer reads files off a customer's server as root, through the agent.
A developer is confined to an app's own folder, and the agent enforces it on the REAL path
with symlinks resolved, since a folder that is a symlink, or holds one, would otherwise
carry a read anywhere the agent is allowed to go. This extracts the function from the
agent as it would land on a server and runs it over a real directory tree with real symlinks.

    python3 tests/run_confine_tests.py
"""
import os, re, shutil, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = open(os.path.join(HERE, '..', 'src', 'lib', 'agent-template.ts')).read()

passed, failures = 0, []
def check(name, cond, detail=''):
    global passed
    if cond:
        passed += 1; print('ok    ' + name)
    else:
        failures.append(name); print('FAIL  ' + name + ('\n        ' + detail if detail else ''))

m = re.search(r"^def confined_ok\(.*?(?=^def _is_noise)", SRC, re.S | re.M)
iz = re.search(r"^def is_allowed\(path\):.*?(?=^def list_directory)", SRC, re.S | re.M)
if not m or not iz:
    print('FAIL  the agent has no confined_ok'); sys.exit(1)

tmp = os.path.realpath(tempfile.mkdtemp(prefix='confine-'))
def mk(*parts, content=None):
    p = os.path.join(tmp, *parts)
    if content is None:
        os.makedirs(p, exist_ok=True)
    else:
        os.makedirs(os.path.dirname(p), exist_ok=True); open(p, 'w').write(content)
    return p

try:
    # A server's layout, rooted in a temp dir so the rule can be run for real.
    shop = mk('var', 'www', 'shop'); mk('var', 'www', 'shop2', 'other.txt', content='x')
    mk('var', 'www', 'shop', 'index.html', content='<html>'); mk('var', 'www', 'shop', 'sub', 'deep.txt', content='ok')
    secret_root = mk('root', '.ssh', 'id_ed25519', content='PRIVATE KEY')
    agent_env = mk('opt', 'symplax-agent', 'agent.env', content='AGENT_SECRET=x')
    mk('opt', 'blog', 'post.md', content='hi')
    ana_key = mk('home', 'ana', '.ssh', 'id_rsa', content='KEY'); mk('home', 'ana', 'shop', 'app.js', content='ok')
    mk('home', 'ana', '.hidden', 'app', 'f.txt', content='h')
    outside = mk('outside', 'notes.txt', content='n')

    ns = {'os': os}
    exec(iz.group(0).replace("ALLOWED_ROOTS", "_ALLOWED"), {**ns, '_ALLOWED': [tmp]}, ns)
    exec(m.group(0), ns)
    ok_ = ns['confined_ok']

    def rules(root):
        return {'root': root,
                'bases': [{'path': os.path.join(tmp, 'var', 'www'), 'depth': 1}, {'path': os.path.join(tmp, 'srv'), 'depth': 1},
                          {'path': os.path.join(tmp, 'opt'), 'depth': 1}, {'path': os.path.join(tmp, 'home'), 'depth': 2}],
                'forbidden': [os.path.join(tmp, 'root'), os.path.join(tmp, 'etc'), os.path.join(tmp, 'opt', 'symplax'), os.path.join(tmp, 'opt', 'symplax-agent')]}

    c = rules(shop)
    check('a file inside the project folder is allowed', ok_(os.path.join(shop, 'index.html'), c))
    check('and one in a subfolder', ok_(os.path.join(shop, 'sub', 'deep.txt'), c))
    check('and the folder itself, to list it', ok_(shop, c))
    check('a sibling folder that only shares the name prefix is not inside it', not ok_(os.path.join(tmp, 'var', 'www', 'shop2', 'other.txt'), c))
    check('a path that climbs out with .. is refused on the real path', not ok_(os.path.join(shop, '..', 'shop2', 'other.txt'), c))
    check('and so is one that climbs into the system', not ok_(os.path.join(shop, '..', '..', '..', 'root', '.ssh', 'id_ed25519'), c))

    # ── symlinks ───────────────────────────────────────────────────────────
    os.symlink(secret_root, os.path.join(shop, 'innocent.txt'))
    os.symlink(agent_env, os.path.join(shop, 'config.env'))
    os.symlink(os.path.join(tmp, 'root'), os.path.join(shop, 'rootlink'))
    os.symlink(outside, os.path.join(shop, 'notes-link'))
    os.symlink(os.path.join(shop, 'index.html'), os.path.join(shop, 'alias.html'))
    link_path = os.path.join(shop, 'innocent.txt')
    check('the old check alone would have allowed a symlink to root\'s key to be read', ns['is_allowed'](link_path) and open(link_path).read() == 'PRIVATE KEY')
    check('a symlink to root\'s private key is refused', not ok_(link_path, c))
    check('a symlink to the agent\'s secret file is refused', not ok_(os.path.join(shop, 'config.env'), c))
    check('a symlink to a whole forbidden directory is refused, and so is anything under it', not ok_(os.path.join(shop, 'rootlink'), c) and not ok_(os.path.join(shop, 'rootlink', '.ssh', 'id_ed25519'), c))
    check('a symlink to any file outside the folder is refused', not ok_(os.path.join(shop, 'notes-link'), c))
    check('a symlink to a file inside the folder is fine', ok_(os.path.join(shop, 'alias.html'), c))

    # ── the folder itself ──────────────────────────────────────────────────
    link_root = os.path.join(tmp, 'var', 'www', 'looks-fine'); os.symlink(os.path.join(tmp, 'root'), link_root)
    check('a project folder that is a symlink to /root is refused', not ok_(os.path.join(link_root, '.ssh', 'id_ed25519'), rules(link_root)))
    link_agent = os.path.join(tmp, 'var', 'www', 'agent-link'); os.symlink(os.path.join(tmp, 'opt', 'symplax-agent'), link_agent)
    check('and one that is a symlink to the agent\'s folder', not ok_(os.path.join(link_agent, 'agent.env'), rules(link_agent)))
    home_link = os.path.join(tmp, 'var', 'www', 'home-link'); os.symlink(os.path.join(tmp, 'home', 'ana'), home_link)
    check('and one that is a symlink to a home directory, which is not an app folder', not ok_(os.path.join(home_link, '.ssh', 'id_rsa'), rules(home_link)))
    hidden_link = os.path.join(tmp, 'var', 'www', 'hidden-link'); os.symlink(os.path.join(tmp, 'home', 'ana', '.hidden', 'app'), hidden_link)
    check('and one that is a symlink into a hidden directory', not ok_(os.path.join(hidden_link, 'f.txt'), rules(hidden_link)))

    # ── where an app folder may be ─────────────────────────────────────────
    check('an app folder under /opt is allowed', ok_(os.path.join(tmp, 'opt', 'blog', 'post.md'), rules(os.path.join(tmp, 'opt', 'blog'))))
    check('so is one inside a user\'s home, two levels down', ok_(os.path.join(tmp, 'home', 'ana', 'shop', 'app.js'), rules(os.path.join(tmp, 'home', 'ana', 'shop'))))
    check('a user\'s home directory itself is not an app folder', not ok_(os.path.join(tmp, 'home', 'ana', 'shop', 'app.js'), rules(os.path.join(tmp, 'home', 'ana'))))
    check('and its keys are not reachable through it', not ok_(ana_key, rules(os.path.join(tmp, 'home', 'ana'))))
    check('a base itself is not an app folder', not ok_(os.path.join(tmp, 'var', 'www', 'shop', 'index.html'), rules(os.path.join(tmp, 'var', 'www'))))
    check('/opt itself is not an app folder, so the agent\'s folder is not reachable through it', not ok_(agent_env, rules(os.path.join(tmp, 'opt'))))
    check('the agent\'s own folder is forbidden even as a project root', not ok_(agent_env, rules(os.path.join(tmp, 'opt', 'symplax-agent'))))
    check('a folder inside a hidden directory is not an app folder', not ok_(os.path.join(tmp, 'home', 'ana', '.hidden', 'app', 'f.txt'), rules(os.path.join(tmp, 'home', 'ana', '.hidden', 'app'))))
    check('a folder under no base is not an app folder', not ok_(outside, rules(os.path.join(tmp, 'outside'))))

    # ── garbage in ─────────────────────────────────────────────────────────
    check('no rules at all is a refusal', not ok_(os.path.join(shop, 'index.html'), {}))
    check('rules with no folder is a refusal', not ok_(os.path.join(shop, 'index.html'), {'bases': c['bases'], 'forbidden': c['forbidden']}))
    check('a missing path is a refusal', not ok_('', c))
finally:
    shutil.rmtree(tmp, ignore_errors=True)

# ── It is actually wired in ───────────────────────────────────────────────
a = SRC.index("if atype in ['server_list_directory', 'list_directory']:")
b = SRC.index("elif atype == 'logs':")
block = SRC[a:b]
check('listing a directory is confined before it runs', block.index("confined_ok(path, confine)") < block.index("entries = list_directory(path)"))
check('reading a file is confined before it runs', block.rindex("confined_ok(path, confine)") < block.index("content, size = read_file(path)"))
check('both refuse with a clear message', block.count("raise Exception('Path is outside the project folder')") == 2)
check('the confinement applies only when the API sends one, so owners and admins are unchanged', block.count("if confine and not confined_ok") == 2)
ver = re.search(r"VERSION\s*=\s*'(\d+)\.(\d+)\.(\d+)'", SRC)
check('the agent is 2.1.48 or later, the first that enforces it', ver and tuple(map(int, ver.groups())) >= (2, 1, 48), str(ver and ver.groups()))

print('\n%d passed, %d failed' % (passed, len(failures)))
sys.exit(1 if failures else 0)
