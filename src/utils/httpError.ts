/**
 * An error whose message is safe to show to the client as-is.
 * Anything else that reaches the global error handler is treated as internal.
 */
export class HttpError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}
