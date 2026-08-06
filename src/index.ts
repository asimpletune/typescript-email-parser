import { Email as _Email } from './email'

export class Email extends _Email { }

export {
  MessageParser,
  ByteStream,
  MessageInput,
  Message,
  MessagePart,
  MessagePartId,
  PartType,
  Header,
  HeaderValue,
  ContentType,
  Attribute,
  Encoding,
  htmlToText,
  textToHtml,
  charsetDecoder,
  CharsetDecoder,
  base64Decode,
  quotedPrintableDecode,
} from './mime'
