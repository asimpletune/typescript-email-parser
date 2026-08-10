import { Email as _Email } from './email'

export class Email extends _Email { }

// Re-export the whole MIME surface rather than a hand-maintained list, so the
// package entry point cannot drift from what `./mime` actually provides.
export * from './mime'
