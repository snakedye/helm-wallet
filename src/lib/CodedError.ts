/** Domain errors retain their own class identity and a stable name in bundled builds. */
export abstract class CodedError<Code extends string> extends Error {
  readonly code: Code
  constructor(message: string, code: Code, options?: ErrorOptions) {
    super(message, options)
    this.code = code
  }
}
