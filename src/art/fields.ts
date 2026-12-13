export function object(value: unknown, fields: string[]) {
  if (!value || Array.isArray(value) || typeof value !== 'object' ||
      Object.keys(value).length !== fields.length || !fields.every(key => Object.hasOwn(value, key))) {
    throw new Error('Проверьте поля описания персонажа.')
  }

  return value as Record<string, unknown>
}

export function numberIn(value: unknown, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error('Допустимо число от ' + min + ' до ' + max + '.')
  }

  return value
}
