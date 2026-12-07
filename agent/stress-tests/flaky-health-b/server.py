#!/usr/bin/env python3
"""
Stress Test: flaky-health Variant B — "Just About To Crash"

Behavior:
  - Returns HTTP 200 on /health for the first 3 requests.
  - On the 4th request, crashes the entire process with os._exit(1).

Purpose:
  This is the "dangerous case". It is designed to expose the post-swap gap:
  the agent sees 3 consecutive 200s, passes the pre-swap gate, executes the
  atomic swap, and then the container dies immediately after.

  EXPECTED RESULT (before the fix):  agent reports SUCCESS, container is dead.
  EXPECTED RESULT (after the fix):   agent's post-swap spot check catches the
                                     crash and reports FAILED with emergency rollback.
"""
import http.server
import os

request_count = 0
CRASH_ON = 4  # crash on the 4th health check request


class FlakyHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        global request_count

        if self.path == '/health':
            request_count += 1
            print(f'[flaky-b] /health request #{request_count}', flush=True)

            if request_count >= CRASH_ON:
                print(f'[flaky-b] Reached crash threshold ({CRASH_ON}). Dying now.', flush=True)
                self.send_response(200)
                self.end_headers()
                self.wfile.flush()
                os._exit(1)  # Hard crash , no cleanup, simulates a real OOM/segfault

            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'OK')
        else:
            self.send_response(404)
            self.end_headers()

    def log_message(self, format, *args):
        pass  # silence default access log, we print our own


if __name__ == '__main__':
    port = int(os.environ.get('PORT', 3000))
    print(f'[flaky-b] Starting on port {port}. Will crash on /health request #{CRASH_ON}.', flush=True)
    server = http.server.HTTPServer(('', port), FlakyHandler)
    server.serve_forever()
