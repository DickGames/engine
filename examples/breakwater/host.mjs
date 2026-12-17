import {createHost as actionsHost} from '../action-host.mjs'
export const createHost = options => actionsHost({...options, key:'breakwater:actions'})
