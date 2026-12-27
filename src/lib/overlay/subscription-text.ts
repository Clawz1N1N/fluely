// The final IPC result may arrive before the last channel message.
export async function* subscriptionText(
  signal: AbortSignal,
  request: (receive: (text: string) => void) => Promise<string>,
): AsyncGenerator<string> {
  signal.throwIfAborted();
  let wake = () => {};
  let pending = '', sent = '';
  let result: { text: string } | { error: unknown } | undefined;
  const notify = () => wake();
  const completion = request(text => {
    if (result || signal.aborted) return;
    pending += text;
    notify();
  });
  completion.then(text => { result = { text }; notify(); },
    error => { result = { error }; notify(); });
  signal.addEventListener('abort', notify);
  try {
    for (;;) {
      signal.throwIfAborted();
      if (pending) {
        const chunk = pending;
        pending = '';
        sent += chunk;
        yield chunk;
      } else if (result) {
        if ('error' in result) throw result.error;
        if (!result.text.startsWith(sent)) throw new Error('Subscription client returned inconsistent text.');
        if (result.text.length > sent.length) yield result.text.slice(sent.length);
        return;
      } else {
        await new Promise<void>(resolve => { wake = resolve; });
      }
    }
  } finally {
    signal.removeEventListener('abort', notify);
  }
}
