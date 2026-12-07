#!/usr/bin/env python3
"""Builds get.sh (and public/install.sh, the copy symplax.com serves), the one file people download, from install.sh.

install.sh carries two placeholders, #@@COMPOSE@@ and #@@NGINX@@, filled here
with docker-compose.yml and nginx-dashboard.conf, so the installer needs
nothing else from anywhere. Run after changing any of the three:

    python3 selfhost/make-installer.py

server/tests/selfhost-installer.test.ts fails if get.sh is out of date.
"""
import os

here = os.path.dirname(os.path.abspath(__file__))
read = lambda name: open(os.path.join(here, name)).read()

script = read('install.sh')
compose = read('docker-compose.yml').rstrip('\n')
nginx = read('nginx-dashboard.conf').rstrip('\n')
for marker, body, end in (('#@@COMPOSE@@', compose, 'COMPOSE'), ('#@@NGINX@@', nginx, 'NGINX')):
    assert script.count(marker) == 1, marker
    # A line equal to the heredoc's end word would cut the file short.
    assert end not in body.splitlines(), end
    script = script.replace(marker, body)

shebang, rest = script.split('\n', 1)
built = shebang + '\n# GENERATED from selfhost/install.sh by make-installer.py. Edit those, not this.\n' + rest
# get.sh in the repo, and the same file on the website, where
#   curl -fsSL https://symplax.com/install.sh | sudo bash
# finds it (public/ is served as is).
for out in (os.path.join(here, 'get.sh'), os.path.join(here, '..', 'public', 'install.sh')):
    with open(out, 'w') as f:
        f.write(built)
    os.chmod(out, 0o755)
    print('wrote', os.path.normpath(out))
