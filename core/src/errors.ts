/**
 * Typed errors for the FATHOM semantic core.
 *
 * Every failure mode named in the frozen v0.1 contract maps to one of these
 * classes so callers can react to a type, not a message string.
 */
export class FathomError extends Error {
  public readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = new.target.name;
    this.code = code;
  }
}

/** Scene does not satisfy the scene schema (or an input value is malformed). */
export class FathomValidationError extends FathomError {
  constructor(message: string, code = "validation") {
    super(message, code);
  }
}

/** Broken referential integrity: unknown element, dangling reference, cycle, invalid patch. */
export class FathomIntegrityError extends FathomError {
  constructor(message: string, code = "integrity") {
    super(message, code);
  }
}

/** Key grammar, allocation, uniqueness or immutability violation (ADR 0010). */
export class FathomKeyError extends FathomError {
  constructor(message: string, code = "key") {
    super(message, code);
  }
}

/** Proposal lifecycle violation (ADR 0005): unknown proposal, terminal re-decision, missing actor. */
export class FathomProposalError extends FathomError {
  constructor(message: string, code = "proposal") {
    super(message, code);
  }
}

/** Scene store failure: missing scene, invalid JSON, lock problems, write failure. */
export class FathomStoreError extends FathomError {
  constructor(message: string, code = "store") {
    super(message, code);
  }
}