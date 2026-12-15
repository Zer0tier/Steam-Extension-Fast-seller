// A small serial queue that spaces requests out and backs off when Steam
// answers "too many requests" (HTTP 429). One limiter per endpoint family.
(function (root) {
  'use strict';

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  class RateLimiter {
    constructor({ name, minIntervalMs, backoffMs = 60000, maxBackoffMs = 10 * 60000, onWait } = {}) {
      this.name = name || 'requests';
      this.minIntervalMs = minIntervalMs || 1000;
      this.baseBackoffMs = backoffMs;
      this.maxBackoffMs = maxBackoffMs;
      this.onWait = onWait || (() => {});
      this.nextAllowedAt = 0;
      this.strikes = 0;
      this.chain = Promise.resolve();
    }

    // Run `task` (an async function) when the limiter allows it. Tasks run one
    // at a time in the order they were scheduled.
    schedule(task, { signal } = {}) {
      const run = async () => {
        if (signal && signal.aborted) throw new DOMException('Stopped', 'AbortError');
        const wait = this.nextAllowedAt - Date.now();
        if (wait > 0) {
          if (wait > 2000) this.onWait(this.name, wait);
          await sleep(wait);
        }
        if (signal && signal.aborted) throw new DOMException('Stopped', 'AbortError');
        try {
          return await task();
        } finally {
          this.nextAllowedAt = Math.max(this.nextAllowedAt, Date.now() + this.jitter(this.minIntervalMs));
        }
      };
      const result = this.chain.then(run, run);
      this.chain = result.catch(() => {});
      return result;
    }

    jitter(ms) {
      return Math.round(ms * (0.9 + Math.random() * 0.3));
    }

    // Call when Steam rate-limits us. Each strike in a row doubles the pause.
    backoff() {
      this.strikes++;
      const ms = Math.min(this.maxBackoffMs, this.baseBackoffMs * 2 ** (this.strikes - 1));
      this.nextAllowedAt = Date.now() + ms;
      return ms;
    }

    ok() {
      this.strikes = 0;
    }
  }

  root.SFS = root.SFS || {};
  root.SFS.RateLimiter = RateLimiter;
  root.SFS.sleep = sleep;
})(typeof globalThis !== 'undefined' ? globalThis : this);
