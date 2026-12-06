/** A request the AI (or user) made that is invalid or unsupported; safe to show to the model and user. */
export class AiInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AiInputError';
  }
}
