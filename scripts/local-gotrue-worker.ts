// Entry of the local GoTrue Worker (see ./lib/local-gotrue.ts). Only a default export:
// workerd treats named exports of an entry module as entrypoints.
import { forwardToLocalGoTrue } from './lib/local-gotrue.ts'

export default {
  fetch: forwardToLocalGoTrue,
}
