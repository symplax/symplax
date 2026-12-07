"""
What the builder should make of a repository.

Every case is a repo shape and the Dockerfile it should produce. Three of them
are regressions for bugs a user found before we did, which is the reason this
file exists at all:

  - `node node index.js` from a package.json with no start script
  - public variables missing from the build
  - secrets missing from the build

Expectations are deliberately narrow. `cmd` is matched exactly because that is
the line that decides whether a container starts, and a test that only checked
"contains node" would have passed throughout the `node node index.js` bug.
"""

PKG = lambda **kw: __import__('json').dumps(kw)

CASES = [
    # ---- Node: the entry point, which is where the real bug lived ----------
    {
        'name': 'node: start script wins',
        'files': {'package.json': PKG(name='a', scripts={'start': 'node app.js'},
                                      dependencies={'express': '^4'}),
                  'app.js': 'x'},
        'detected': 'Express',
        'cmd': 'npm run start',
    },
    {
        'name': 'node: no start script, index.js present',
        'files': {'package.json': PKG(name='b', dependencies={'express': '^4'}),
                  'index.js': 'x'},
        'detected': 'Express',
        'cmd': 'node index.js',
    },
    {
        # The regression. main names a file that is not in the repo and the real
        # entry is serve.mjs; the old code emitted `node node index.js`.
        'name': 'node: main points at a missing file, a real entry exists',
        'files': {'package.json': PKG(name='oa', main='index.js', type='module',
                                      scripts={'test': 'echo'},
                                      dependencies={'puppeteer': '^25'}),
                  'index.html': '<html>', 'serve.mjs': 'x'},
        'detected': 'Node.js',
        'cmd': 'node serve.mjs',
        'not_in_cmd': ['node node'],
    },
    {
        'name': 'node: main names a real file in a subdirectory',
        'files': {'package.json': PKG(name='c', main='src/boot.js',
                                      dependencies={'fastify': '^4'}),
                  'src/boot.js': 'x'},
        'detected': 'Fastify',
        'cmd': 'node src/boot.js',
    },
    {
        'name': 'node: nothing recognisable still produces a runnable guess',
        'files': {'package.json': PKG(name='d', dependencies={'express': '^4'})},
        'detected': 'Express',
        'cmd': 'node index.js',
        'not_in_cmd': ['node node'],
    },

    # ---- Node: framework labels -------------------------------------------
    {'name': 'node: Next.js', 'detected': 'Next.js', 'cmd': 'npm run start',
     'files': {'package.json': PKG(name='n', scripts={'start': 'next start', 'build': 'next build'},
                                   dependencies={'next': '^15'})}},
    {'name': 'node: NestJS', 'detected': 'NestJS', 'cmd': 'npm run start',
     'files': {'package.json': PKG(name='n', scripts={'start': 'nest start'},
                                   dependencies={'@nestjs/core': '^10'})}},
    {'name': 'node: Remix', 'detected': 'Remix', 'cmd': 'npm run start',
     'files': {'package.json': PKG(name='n', scripts={'start': 'remix-serve'},
                                   dependencies={'@remix-run/node': '^2'})}},

    # ---- Node: static frontends -------------------------------------------
    {
        'name': 'static: Vite builds and is served, not npm-started',
        'files': {'package.json': PKG(name='v', scripts={'build': 'vite build'},
                                      devDependencies={'vite': '^5'})},
        'detected_contains': 'Vite',
        'cmd_contains': 'http.server',
    },
    {
        'name': 'static: Create React App',
        'files': {'package.json': PKG(name='v', scripts={'build': 'react-scripts build'},
                                      dependencies={'react-scripts': '^5'})},
        'detected_contains': 'Create React App',
        'cmd_contains': 'http.server',
    },
    {
        # A backend dependency must win: serving dist/ would drop the server.
        'name': 'static: a backend dependency beats a build script',
        'files': {'package.json': PKG(name='v', scripts={'build': 'vite build', 'start': 'node server.js'},
                                      dependencies={'express': '^4'}, devDependencies={'vite': '^5'})},
        'detected': 'Express',
        'cmd': 'npm run start',
    },

    # ---- Node: package managers -------------------------------------------
    {'name': 'node: yarn lockfile', 'detected': 'Express', 'cmd': 'node index.js',
     'in_dockerfile': ['yarn install --frozen-lockfile'],
     'files': {'package.json': PKG(name='y', dependencies={'express': '^4'}),
               'yarn.lock': '', 'index.js': 'x'}},
    {'name': 'node: pnpm lockfile', 'detected': 'Express', 'cmd': 'node index.js',
     'in_dockerfile': ['pnpm install --frozen-lockfile'],
     'files': {'package.json': PKG(name='y', dependencies={'express': '^4'}),
               'pnpm-lock.yaml': '', 'index.js': 'x'}},
    {'name': 'node: npm lockfile without a build omits dev deps',
     'detected': 'Express', 'cmd': 'node index.js',
     'in_dockerfile': ['npm ci --omit=dev'],
     'files': {'package.json': PKG(name='y', dependencies={'express': '^4'}),
               'package-lock.json': '{}', 'index.js': 'x'}},
    {'name': 'node: npm lockfile with a build keeps dev deps',
     'detected': 'Express', 'cmd': 'npm run start',
     'in_dockerfile': ['npm ci'], 'not_in_dockerfile': ['npm ci --omit=dev'],
     'files': {'package.json': PKG(name='y', scripts={'start': 'node .', 'build': 'tsc'},
                                   dependencies={'express': '^4'}),
               'package-lock.json': '{}'}},

    # ---- Prisma, whose postinstall runs during the install ------------------
    {
        # Reported by a real import: npm ci runs `prisma generate` through
        # postinstall, and with only the manifests copied the schema is not
        # there yet, so the build dies with "Could not find Prisma Schema".
        'name': 'node: a Prisma schema is copied before the install needs it',
        'files': {
            'package.json': PKG(name='p', scripts={'start': 'node .', 'postinstall': 'prisma generate'},
                                dependencies={'express': '^4', 'prisma': '^6'}),
            'package-lock.json': '{}',
            'prisma/schema.prisma': 'generator client { provider = "prisma-client-js" }',
        },
        'detected': 'Express',
        'in_dockerfile': ['COPY prisma ./prisma'],
    },
    {
        'name': 'node: a root schema.prisma is copied too',
        'files': {
            'package.json': PKG(name='p', scripts={'start': 'node .', 'postinstall': 'prisma generate'},
                                dependencies={'express': '^4'}),
            'package-lock.json': '{}',
            'schema.prisma': 'generator client { provider = "prisma-client-js" }',
        },
        'detected': 'Express',
        'in_dockerfile': ['COPY schema.prisma ./'],
    },
    {
        'name': 'node: a project without Prisma gains no stray COPY',
        'files': {
            'package.json': PKG(name='p', scripts={'start': 'node .'}, dependencies={'express': '^4'}),
            'package-lock.json': '{}',
        },
        'detected': 'Express',
        'not_in_dockerfile': ['prisma'],
    },

    # ---- Python -----------------------------------------------------------
    {'name': 'python: Django', 'detected': 'Django', 'cmd_contains': 'gunicorn',
     'files': {'requirements.txt': 'django==5.0', 'manage.py': 'x',
               'proj/wsgi.py': 'application = 1'}},
    {'name': 'python: FastAPI', 'detected': 'FastAPI', 'cmd_contains': 'uvicorn main:app',
     'files': {'requirements.txt': 'fastapi\nuvicorn', 'main.py': 'app = 1'}},
    {'name': 'python: Flask', 'detected': 'Flask', 'cmd_contains': 'gunicorn app:app',
     'files': {'requirements.txt': 'flask', 'app.py': 'app = Flask(__name__)'}},
    {'name': 'python: Flask under a non-default variable name',
     'detected': 'Flask', 'cmd_contains': 'gunicorn app:application',
     'files': {'requirements.txt': 'flask', 'app.py': 'application = Flask(__name__)'}},

    # ---- The other languages ----------------------------------------------
    {'name': 'go', 'detected_contains': 'Go', 'files': {'go.mod': 'module x', 'main.go': 'package main'}},
    {'name': 'rust', 'detected_contains': 'Rust', 'files': {'Cargo.toml': '[package]', 'src/main.rs': 'fn main(){}'}},
    {'name': 'ruby: Rails', 'detected_contains': 'Rails',
     'files': {'Gemfile': "gem 'rails'", 'config.ru': 'run X', 'bin/rails': 'x'}},
    {'name': 'java: maven', 'detected_contains': 'Java', 'files': {'pom.xml': '<project/>'}},
    {'name': 'java: gradle', 'detected_contains': 'Java', 'files': {'build.gradle': 'plugins {}'}},
    {'name': 'php', 'detected_contains': 'PHP', 'files': {'index.php': '<?php'}},
    # Laravel: a package.json for Vite made it a Node app, and the old PHP path
    # ran composer before artisan existed, on PHP's dev server, MySQL driver only.
    {
        'name': 'laravel: with Vite is Laravel, not Node',
        'files': {'artisan': '<?php', 'composer.json': '{"require": {"laravel/framework": "^12.0"}}',
                  'package.json': PKG(name='a', scripts={'build': 'vite build', 'dev': 'vite'},
                                      devDependencies={'vite': '^7', 'laravel-vite-plugin': '^2'}),
                  'package-lock.json': '{}'},
        'detected_contains': 'Laravel',
        'cmd': 'apache2-foreground',
        # The extensions, Redis and Composer come from the base image (base-images/php-laravel.Dockerfile).
        'in_dockerfile': ['php-8.4-laravel', 'auto_prepend_file=/usr/local/etc/php/symplax-env.php',
                          '--no-scripts --no-autoloader', 'composer dump-autoload',
                          'RUN npm ci && npm run build', 'DocumentRoot /var/www/html/public',
                          'Listen ${PORT}', 'ENV PORT=8080 LOG_CHANNEL=stderr', 'EXPOSE 8080'],
        'not_in_dockerfile': ['artisan serve', 'npm run start', 'composer install --no-dev --optimize-autoloader', 'docker-php-ext-install', 'pecl install'],
    },
    {
        'name': 'laravel: PHP version follows composer.json',
        'files': {'artisan': '<?php', 'composer.json': '{"require": {"php": "~8.2.0"}}'},
        'detected_contains': 'PHP 8.2',
        'in_dockerfile': ['php-8.2-laravel'],
    },
    {
        'name': 'laravel: ^8.2 gets the newest PHP it allows',
        'files': {'artisan': '<?php', 'composer.json': '{"require": {"php": "^8.2"}}'},
        'in_dockerfile': ['php-8.4-laravel'],
    },
    {
        'name': 'laravel: composer runs its scripts only after the code is in',
        'files': {'artisan': '<?php', 'composer.json': '{}'},
        'detected_contains': 'Laravel',
        'not_in_dockerfile': ['npm', 'node_modules'],
    },
    {
        'name': 'laravel: BUILD_COMMAND replaces the asset build',
        'files': {'artisan': '<?php', 'composer.json': '{}',
                  'package.json': PKG(name='a', scripts={'build': 'vite build'})},
        'env': {'BUILD_COMMAND': 'npm install && npm run production'},
        'detected_contains': 'Laravel',
        'in_dockerfile': ['RUN npm install && npm run production'],
    },
    {
        'name': 'laravel: START_COMMAND still wins',
        'files': {'artisan': '<?php', 'composer.json': '{}'},
        'env': {'START_COMMAND': 'php artisan octane:start --host=0.0.0.0 --port=8080'},
        'cmd': 'php artisan octane:start --host=0.0.0.0 --port=8080',
    },
    {'name': 'bare script: a single file with no manifest',
     'detected_contains': '', 'files': {'index.js': 'console.log(1)'}},

    # ---- Settings-tab overrides -------------------------------------------
    {
        'name': 'override: START_COMMAND replaces the detected command',
        'files': {'package.json': PKG(name='a', scripts={'start': 'node app.js'},
                                      dependencies={'express': '^4'})},
        'env': {'START_COMMAND': 'node custom-entry.js --flag'},
        'detected': 'Express',
        'cmd': 'node custom-entry.js --flag',
    },
    {
        'name': 'override: BUILD_COMMAND replaces the build step',
        'files': {'package.json': PKG(name='a', scripts={'start': 'node app.js', 'build': 'tsc'},
                                      dependencies={'express': '^4'})},
        'env': {'BUILD_COMMAND': 'npm run compile'},
        'detected': 'Express',
        'in_dockerfile': ['RUN npm run compile'],
    },

    # ---- Dependencies that compile C++ while they install ------------------
    # node:20-slim has no compiler, so these died inside `npm ci` with forty
    # lines of node-gyp output whose headline was "You need to install the
    # latest version of Python", on a Node app, where Python alone fixes
    # nothing. The toolchain is ~200 MB, so it has to arrive only when needed:
    # both directions are asserted, and the second case is the one that keeps
    # ordinary builds fast.
    {
        'name': 'node: a native dependency gets a compiler',
        'files': {'package.json': PKG(name='n', scripts={'start': 'node i.js'},
                                      dependencies={'express': '^4', 'argon2': '^0.41'}),
                  'package-lock.json': '{"lockfileVersion":3,"packages":{}}',
                  'i.js': 'x'},
        'detected': 'Express',
        'in_dockerfile': ['python3 make g++'],
    },
    {
        # The marker npm writes for anything that compiles, here without the
        # package being named in dependencies, a transitive native module.
        'name': 'node: node-gyp-build in the lockfile is enough',
        'files': {'package.json': PKG(name='n', scripts={'start': 'node i.js'},
                                      dependencies={'express': '^4'}),
                  'package-lock.json': '{"lockfileVersion":3,"packages":{"node_modules/node-gyp-build":{}}}',
                  'i.js': 'x'},
        'detected': 'Express',
        'in_dockerfile': ['python3 make g++'],
    },
    {
        'name': 'node: a plain app is not made to pay for a compiler',
        'files': {'package.json': PKG(name='n', scripts={'start': 'node i.js'},
                                      dependencies={'express': '^4'}),
                  'package-lock.json': '{"lockfileVersion":3,"packages":{"node_modules/express":{}}}',
                  'i.js': 'x'},
        'detected': 'Express',
        'not_in_dockerfile': ['python3 make g++'],
    },

    # ---- Dev dependencies survive the app's own NODE_ENV -------------------
    # The install runs with the app's variables sourced, and every package
    # manager reads NODE_ENV=production as "skip devDependencies". An app that
    # sets it, correct, and what our docs tell people to do, lost its build
    # tooling and died on "tsdown: not found" for a package sitting in
    # package.json. Asking for dev explicitly beats the variable.
    {
        'name': 'node: a build step asks for dev dependencies explicitly',
        'files': {'package.json': PKG(name='b', scripts={'start': 'node dist/i.js', 'build': 'tsdown'},
                                      dependencies={'express': '^4'},
                                      devDependencies={'tsdown': '^0.9'}),
                  'package-lock.json': '{"lockfileVersion":3,"packages":{}}'},
        'detected': 'Express',
        'in_dockerfile': ['npm ci --include=dev'],
    },
    {
        # No build step means nothing needs them, and shipping them would
        # only make the image bigger.
        'name': 'node: with no build step, dev dependencies stay out',
        'files': {'package.json': PKG(name='b', scripts={'start': 'node i.js'},
                                      dependencies={'express': '^4'}),
                  'package-lock.json': '{"lockfileVersion":3,"packages":{}}',
                  'i.js': 'x'},
        'detected': 'Express',
        'in_dockerfile': ['npm ci --omit=dev'],
    },
    {
        'name': 'yarn: a build step overrides a production NODE_ENV too',
        'files': {'package.json': PKG(name='y', scripts={'start': 'node dist/i.js', 'build': 'vite build'},
                                      dependencies={'express': '^4'}),
                  'yarn.lock': '# yarn lockfile v1\n'},
        'detected': 'Express',
        'in_dockerfile': ['--production=false'],
    },

    # ---- The Node version the app asked for --------------------------------
    # Every Node app was built on 20 whatever it declared. An app on
    # engines >=24 failed with "Failed to import module unrun", a package it
    # does not depend on and that is not missing. Its bundler reached for it
    # only because Node 20 cannot strip TypeScript, which 22 and above do
    # natively. Nothing in that error mentions Node, and it builds fine on a
    # developer's machine.
    {
        'name': 'node: engines picks the runtime the app asked for',
        'files': {'package.json': PKG(name='n', engines={'node': '>=24'},
                                      scripts={'start': 'node i.js'},
                                      dependencies={'express': '^4'}),
                  'i.js': 'x'},
        'detected': 'Express',
        'in_dockerfile': ['FROM node:24-slim'],
    },
    {
        'name': 'node: ">=14" means 14 or newer, so it gets the default and not the dead 14 image',
        'files': {'package.json': PKG(name='n', engines={'node': '>=14'}, scripts={'start': 'node app.js'})},
        'in_dockerfile': ['node-20-slim'],
        'not_in_dockerfile': ['FROM node:14-slim'],
    },
    {
        'name': 'node: a range with a ceiling is still honoured',
        'files': {'package.json': PKG(name='n', engines={'node': '>=16 <17'}, scripts={'start': 'node app.js'})},
        'in_dockerfile': ['FROM node:16-slim'],
    },
    {
        'name': 'node: .nvmrc is honoured when engines is silent',
        'files': {'package.json': PKG(name='n', scripts={'start': 'node i.js'},
                                      dependencies={'express': '^4'}),
                  '.nvmrc': 'v22\n',
                  'i.js': 'x'},
        'detected': 'Express',
        'in_dockerfile': ['FROM node:22-slim'],
    },
    {
        # The common case must keep using the mirrored base image: pulling
        # from Docker Hub is slower and rate limited, so it stays the
        # exception rather than becoming the default.
        'name': 'node: an app that asks for nothing still gets the mirrored base',
        'files': {'package.json': PKG(name='n', scripts={'start': 'node i.js'},
                                      dependencies={'express': '^4'}),
                  'i.js': 'x'},
        'detected': 'Express',
        'in_dockerfile': ['symplax-base-images:node-20-slim'],
        'not_in_dockerfile': ['FROM node:20-slim'],
    },
    {
        'name': 'node: a declared 20 also uses the mirrored base',
        'files': {'package.json': PKG(name='n', engines={'node': '20.x'},
                                      scripts={'start': 'node i.js'},
                                      dependencies={'express': '^4'}),
                  'i.js': 'x'},
        'detected': 'Express',
        'in_dockerfile': ['symplax-base-images:node-20-slim'],
    },
    # The registry is not typed into the builder: it is wherever the app image is pushed. The account below is made up.
    {
        'name': 'registry: a hosted build takes its bases from the registry it pushes to',
        'env': {'ECR_IMAGE_URI': '123456789012.dkr.ecr.eu-west-1.amazonaws.com/app-x:abc123'},
        'files': {'package.json': PKG(name='n', scripts={'start': 'node i.js'},
                                      dependencies={'express': '^4'}),
                  'i.js': 'x'},
        'detected': 'Express',
        'in_dockerfile': ['FROM 123456789012.dkr.ecr.eu-west-1.amazonaws.com/symplax-base-images:node-20-slim'],
    },
    {
        'name': "registry: a build on a customer's own server names the mirror with no registry",
        'env': {'ECR_IMAGE_URI': 'symplax-local/app-x:abc123'},
        'files': {'package.json': PKG(name='n', scripts={'start': 'node i.js'},
                                      dependencies={'express': '^4'}),
                  'i.js': 'x'},
        'detected': 'Express',
        'in_dockerfile': ['FROM symplax-base-images:node-20-slim'],
        'not_in_dockerfile': ['.dkr.ecr.'],
    },

    # ---- No manifest at all -----------------------------------------------
    {
        'name': 'unknown: an empty repo is refused rather than guessed at',
        'files': {'README.md': '# hi'},
        'expect_failure': True,
    },
]
