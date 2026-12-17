import test from 'node:test'
import assert from 'node:assert/strict'
import {createLocale} from './locale.mjs'

const catalog = {
  en: {
    hello: 'Hello, {name}!',
    items: {one: '{count} item', other: '{count} items'},
    onlyEn: 'English only',
  },
  ru: {
    hello: 'Привет, {name}!',
    items: {
      one: '{count} предмет',
      few: '{count} предмета',
      many: '{count} предметов',
      other: '{count} предмета',
    },
  },
  'en-GB': {
    hello: 'Hallo, {name}!',
  },
}

test('rejects bad input', () => {
  assert.throws(() => createLocale(null, 'en', 'en'), TypeError)
  assert.throws(() => createLocale([], 'en', 'en'), TypeError)
  assert.throws(() => createLocale(catalog, '', 'en'), TypeError)
  assert.throws(() => createLocale(catalog, 'en', ''), TypeError)
  assert.throws(() => createLocale(catalog, 'en', 'de'), TypeError)
  const loc = createLocale(catalog, 'en', 'en')
  assert.throws(() => loc.set(''), TypeError)
  assert.throws(() => loc.set(1), TypeError)
  assert.throws(() => loc.t(''), TypeError)
  assert.throws(() => loc.t(null), TypeError)
  assert.throws(() => loc.missing(''), TypeError)
})

test('region falls back to language base then fallback', () => {
  const loc = createLocale(catalog, 'ru-RU', 'en')
  assert.equal(loc.locale, 'ru-RU')
  assert.equal(loc.t('hello', {name: 'Миша'}), 'Привет, Миша!')
  assert.equal(loc.t('onlyEn'), 'English only')
  loc.set('en-GB')
  assert.equal(loc.locale, 'en-GB')
  assert.equal(loc.t('hello', {name: 'Sam'}), 'Hallo, Sam!')
  assert.equal(loc.t('items', {count: 2}), '2 items')
})

test('Russian plurals via Intl.PluralRules', () => {
  const loc = createLocale(catalog, 'ru', 'en')
  assert.equal(loc.t('items', {count: 1}), '1 предмет')
  assert.equal(loc.t('items', {count: 2}), '2 предмета')
  assert.equal(loc.t('items', {count: 5}), '5 предметов')
  assert.equal(loc.t('items', {count: 21}), '21 предмет')
  assert.equal(loc.t('items', {count: 22}), '22 предмета')
  assert.equal(loc.t('items', {count: 25}), '25 предметов')
})

test('missing keys and safe plain-text params', () => {
  const loc = createLocale(catalog, 'ru', 'en')
  assert.deepEqual(loc.missing('ru'), ['onlyEn'])
  assert.deepEqual(loc.missing('ru-RU'), ['onlyEn'])
  assert.deepEqual(loc.missing('en'), [])
  assert.equal(loc.t('nope'), 'nope')
  assert.equal(loc.t('hello', {name: '<b>x</b>'}), 'Привет, <b>x</b>!')
  assert.equal(loc.t('hello', {name: '{name}'}), 'Привет, {name}!')
  assert.equal(loc.t('hello', {}), 'Привет, {name}!')
})
