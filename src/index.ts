import { Email } from './mime/types'
import {
  parseEmail, parseEmailHeaders, parseEmailStream, parseEmailStreamHeaders,
} from './mime/parser'
import { parseStrict } from './strict'

/*
 * Wire the parsers onto `Email` here rather than inside the class.
 *
 * The parsers need the `Email` type to construct results, so having the class
 * import them back would be a cycle -- and the strict parser pulls in the
 * 6k-line generated PEG parser, which only `parseStrict` should require.
 */
Email.parse = parseEmail
Email.parseHeaders = parseEmailHeaders
Email.parseStream = parseEmailStream
Email.parseStreamHeaders = parseEmailStreamHeaders
Email.parseStrict = (input: string): Email | undefined => {
  let prepended = parseStrict(input)
  if (prepended === undefined) return undefined
  let email = parseEmail(input)
  if (email === undefined) return undefined
  email.prepended = prepended
  return email
}

export * from './mime'
export { parseStrict } from './strict'
