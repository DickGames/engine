// Pure market accounts, trade/craft, and supply-demand quotes for Mauri. No imports.
// Usage: const m=createMarket({a:{coins:10,items:{ore:2}},b:{coins:0,items:{}}); m.trade('a','b','ore',1,3); quote(10,5,5)

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])
const MAX = Number.MAX_SAFE_INTEGER

function plain(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Expected ' + label + ' object')
  }
  return value
}

function keyName(key, label) {
  if (typeof key !== 'string' || !key) throw new TypeError('Expected non-empty ' + label)
  if (UNSAFE.has(key)) throw new Error('Unsafe key "' + key + '"')
  return key
}

function nonNegInt(n, label) {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) {
    throw new RangeError('Expected non-negative integer ' + label)
  }
  return n === 0 ? 0 : n
}

function posInt(n, label) {
  if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) {
    throw new RangeError('Expected positive integer ' + label)
  }
  return n
}

function addSafe(a, b, label) {
  if (b > MAX - a) throw new RangeError('Integer overflow in ' + label)
  const s = a + b
  return s === 0 ? 0 : s
}

function mulSafe(a, b, label) {
  if (a === 0 || b === 0) return 0
  if (a > MAX / b) throw new RangeError('Integer overflow in ' + label)
  return a * b
}

function copyItems(src, label) {
  plain(src, label)
  const out = Object.create(null)
  for (const id of Object.keys(src)) {
    keyName(id, label + ' id')
    const n = src[id]
    if (!Number.isInteger(n) || n <= 0) {
      throw new RangeError('Expected positive integer ' + label + '.' + id)
    }
    out[id] = n
  }
  return out
}

function copyAccounts(src) {
  plain(src, 'accounts')
  const out = Object.create(null)
  for (const id of Object.keys(src)) {
    keyName(id, 'account id')
    const row = plain(src[id], 'accounts.' + id)
    out[id] = {
      coins: nonNegInt(row.coins, 'accounts.' + id + '.coins'),
      items: copyItems(row.items, 'accounts.' + id + '.items'),
    }
  }
  return out
}

function sortedItems(items) {
  const out = {}
  for (const id of Object.keys(items).sort()) out[id] = items[id]
  return out
}

function snapshotAccounts(accounts) {
  const out = {}
  for (const id of Object.keys(accounts).sort()) {
    const row = accounts[id]
    out[id] = {coins: row.coins, items: sortedItems(row.items)}
  }
  return out
}

function owned(row, item) {
  return row.items[item] || 0
}

function addItem(row, item, n) {
  const next = addSafe(owned(row, item), n, 'items.' + item)
  row.items[item] = next
}

function removeItem(row, item, n) {
  const have = owned(row, item)
  if (have < n) throw new RangeError('Insufficient "' + item + '"')
  const next = have - n
  if (next === 0) delete row.items[item]
  else row.items[item] = next
}

/**
 * Deterministic unit price from base, stock, and demand.
 * Ties (stock === demand) return basePrice; higher demand raises price.
 */
export function quote(basePrice, stock, demand) {
  const base = nonNegInt(basePrice, 'basePrice')
  const s = nonNegInt(stock, 'stock')
  const d = nonNegInt(demand, 'demand')
  const num = mulSafe(base, d + 1, 'quote')
  const den = s + 1
  return Math.floor(num / den) === 0 ? 0 : Math.floor(num / den)
}

export function createMarket(accountsInput) {
  let accounts = copyAccounts(accountsInput)

  function requireAccount(id, label) {
    const key = keyName(id, label)
    if (!Object.prototype.hasOwnProperty.call(accounts, key)) {
      throw new RangeError('Unknown account "' + key + '"')
    }
    return key
  }

  function trade(buyerId, sellerId, item, quantity, unitPrice) {
    const buyer = requireAccount(buyerId, 'buyer')
    const seller = requireAccount(sellerId, 'seller')
    if (buyer === seller) throw new RangeError('Buyer and seller must differ')
    const goods = keyName(item, 'item')
    const qty = posInt(quantity, 'quantity')
    const price = nonNegInt(unitPrice, 'unitPrice')
    const total = mulSafe(qty, price, 'trade total')

    const buy = accounts[buyer]
    const sell = accounts[seller]
    if (buy.coins < total) throw new RangeError('Insufficient coins')
    if (owned(sell, goods) < qty) throw new RangeError('Insufficient "' + goods + '"')

    const prevBuyCoins = buy.coins
    const prevSellCoins = sell.coins
    const prevBuyItems = owned(buy, goods)
    const prevSellItems = owned(sell, goods)
    try {
      buy.coins = buy.coins - total
      sell.coins = addSafe(sell.coins, total, 'seller coins')
      removeItem(sell, goods, qty)
      addItem(buy, goods, qty)
    } catch (err) {
      buy.coins = prevBuyCoins
      sell.coins = prevSellCoins
      if (prevBuyItems === 0) delete buy.items[goods]
      else buy.items[goods] = prevBuyItems
      if (prevSellItems === 0) delete sell.items[goods]
      else sell.items[goods] = prevSellItems
      throw err
    }

    return {
      buyer,
      seller,
      item: goods,
      quantity: qty,
      unitPrice: price,
      total,
    }
  }

  function craft(ownerId, inputsInput, outputsInput) {
    const owner = requireAccount(ownerId, 'owner')
    const inputs = copyItems(inputsInput, 'inputs')
    const outputs = copyItems(outputsInput, 'outputs')
    const row = accounts[owner]

    for (const id of Object.keys(inputs)) {
      if (owned(row, id) < inputs[id]) throw new RangeError('Insufficient "' + id + '"')
    }

    const prev = Object.create(null)
    for (const id of new Set([...Object.keys(inputs), ...Object.keys(outputs)])) {
      prev[id] = owned(row, id)
    }

    try {
      for (const id of Object.keys(inputs).sort()) removeItem(row, id, inputs[id])
      for (const id of Object.keys(outputs).sort()) addItem(row, id, outputs[id])
    } catch (err) {
      for (const id of Object.keys(prev)) {
        if (prev[id] === 0) delete row.items[id]
        else row.items[id] = prev[id]
      }
      throw err
    }

    return {
      owner,
      inputs: sortedItems(inputs),
      outputs: sortedItems(outputs),
    }
  }

  function snapshot() {
    return {accounts: snapshotAccounts(accounts)}
  }

  function restore(snap) {
    plain(snap, 'snapshot')
    const next = copyAccounts(snap.accounts)
    accounts = next
  }

  return {trade, craft, snapshot, restore}
}

export default createMarket
