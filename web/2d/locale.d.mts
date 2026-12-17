export type LocalePluralForm = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';

export type LocalePluralMap = Partial<Record<LocalePluralForm, string>>;

export type LocaleEntry = string | LocalePluralMap;

export type LocaleMessages = Record<string, LocaleEntry>;

export type LocaleCatalog = Record<string, LocaleMessages>;

export type LocaleParams = Record<string, unknown>;

/** Message catalog resolver: exact locale → language base → fallback. */
export type Locale = {
  readonly locale: string;
  set(locale: string): Locale;
  t(key: string, params?: LocaleParams): string;
  /** Keys present in fallback but not covered by exact locale or its language base. */
  missing(locale: string): string[];
};

export function createLocale(
  catalog: LocaleCatalog,
  initial: string,
  fallback: string,
): Locale;
