/** An error with an HTTP status whose message is safe to show in the app. */
export class ApiError extends Error {
  constructor(message, status = 500) {
    super(message);
    this.status = status;
  }
}
