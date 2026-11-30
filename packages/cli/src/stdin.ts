// Reads what is piped to a plugin command that takes stdin.

/** How long a pipe may deliver nothing before it counts as no input. */
const FIRST_BYTES_MS = 2_000;

/** The stream a read takes: stdin, or a test's stand-in. */
export type InputStream = AsyncIterable<Uint8Array | string> & {
  readonly destroy?: (() => void) | undefined;
};

/**
 * The text on a stream that is not a terminal. A stream that ends empty, or
 * delivers nothing before the deadline, is no input: a caller may leave stdin
 * open and write nothing. Once data starts the read goes on to the end.
 * `giveUp` settles when a silent stream is given up on; the default is a timer.
 * `gaveUp` is then called, so the person learns that nothing more is waited for.
 */
export async function readPipedInput(
  stream: InputStream,
  giveUp?: Promise<void> | undefined,
  gaveUp?: (() => void) | undefined,
): Promise<string | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline =
    giveUp ??
    new Promise<void>((done) => {
      timer = setTimeout(done, FIRST_BYTES_MS);
    });
  const iterator = stream[Symbol.asyncIterator]();
  try {
    let step = await Promise.race([iterator.next(), deadline.then(() => undefined)]);
    if (step === undefined) {
      // Releases the handle, so the process can end with the pipe still open.
      stream.destroy?.();
      gaveUp?.();
      return undefined;
    }
    const chunks: Buffer[] = [];
    while (!step.done) {
      chunks.push(Buffer.from(step.value));
      step = await iterator.next();
    }
    return chunks.length === 0 ? undefined : Buffer.concat(chunks).toString("utf8");
  } finally {
    clearTimeout(timer);
  }
}
