import {createHash} from 'node:crypto'
import {gameplay as execute} from '../web/gameplay/author.mjs'

export function gameplay(args) {
  return execute(args, text => createHash('sha256').update(text).digest('hex'))
}
