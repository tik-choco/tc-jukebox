import { setTimeout as delay } from "node:timers/promises";

// Chrome's debugging pipe uses NUL-delimited CDP frames on descriptors 3 and 4.
export function connect(browser) {
  let nextId = 0;
  let buffer = "";
  const pending = new Map();
  const listeners = new Map();
  browser.stdio[3].on("error", () => {});
  browser.stdio[4].setEncoding("utf8").on("data", chunk => {
    buffer += chunk;
    let separator;
    while ((separator = buffer.indexOf("\0")) !== -1) {
      const frame = JSON.parse(buffer.slice(0, separator));
      buffer = buffer.slice(separator + 1);
      pending.get(frame.id)?.(frame);
      if (frame.method) for (const listener of listeners.get(frame.method) ?? []) listener(frame.params, frame.sessionId);
    }
  });
  const call = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`DevTools timed out on ${method}`));
    }, 15_000);
    pending.set(id, ({ result, error }) => {
      clearTimeout(timeout);
      pending.delete(id);
      if (error) reject(new Error(`${method}: ${error.message}`));
      else resolve(result);
    });
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
  });
  call.on = (method, listener) => {
    if (!listeners.has(method)) listeners.set(method, new Set());
    listeners.get(method).add(listener);
    return () => listeners.get(method).delete(listener);
  };
  return call;
}

export async function until(check, description) {
  const deadline = Date.now() + 15_000;
  do {
    const value = await check();
    if (value) return value;
    await delay(100);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${description}`);
}

export async function evaluate(call, sessionId, expression) {
  const { result, exceptionDetails } = await call("Runtime.evaluate", {
    expression, awaitPromise: true, returnByValue: true,
  }, sessionId);
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}
