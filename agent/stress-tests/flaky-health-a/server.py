#!/usr/bin/env python3
"""
Stress Test: flaky-health Variant A — Random Flake (30% failure rate)

Behavior:
  - Returns HTTP 200 on /health 70% of the time.
  - Returns HTTP 500 on /health 30% of the time (randomly).
  - Never crashes — keeps running indefinitely.

Purpose:
  Verify that the agent's consecutive_successes counter correctly resets on
  any single failure, preventing a flaky app from ever passing the 3-consecutive
  gate by luck. The deploy should eventually FAIL with a timeout error after 60s.

  EXPECTED RESULT: deployment FAILS with last_reason showing a recent HTTP_500.
                   Agent logs should show repeated resets of consecutive_successes.
"""
import http.server
import random
import os

FAILURE_RATE = 0.3  # 30% chance of 500
request_count = 0


class FlakyHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        global request_count

        if self.path == '/health':
            request_count += 1
            roll = random.random()
            fail = roll < FAILURE_RATE

            status = 500 if fail else 200
            print(f'[flaky-a] /health #{request_count} → {status} (roll={roll:.2f})', flush=True)

            self.send_response(status)
            self.end_headers()
            if not fail:
                self.wfile.write(b'OK')
        else:
            self.send_response(404)
            self.end_headers()

    def log_message(self, format, *args):
        pass


if __name__ == '__main__':
    port = int(os.environ.get('PORT', 3000))
    print(f'[flaky-a] Starting on port {port}. Failure rate: {FAILURE_RATE * 100:.0f}%', flush=True)
    server = http.server.HTTPServer(('', port), FlakyHandler)
    server.serve_forever()
