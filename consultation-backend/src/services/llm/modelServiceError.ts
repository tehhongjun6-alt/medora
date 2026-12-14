export type ModelServiceErrorCode =
  | 'NOT_CONFIGURED'
  | 'TIMEOUT'
  | 'API_ERROR'
  | 'REFUSED'
  | 'INVALID_RESPONSE'

export class ModelServiceError extends Error {
  constructor(
    public readonly code: ModelServiceErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'ModelServiceError'
  }
}
