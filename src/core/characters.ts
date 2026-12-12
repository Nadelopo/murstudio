export const characters = [
  { id: 'cat', name: 'Кот', color: '#eee6ff' },
  { id: 'potato', name: 'Картошка', color: '#ffefce' },
  { id: 'frog', name: 'Лягушка', color: '#d8f8ec' },
  { id: 'shark', name: 'Акула', color: '#ddf2ff' },
  { id: 'panda', name: 'Панда', color: '#ffe2e6' },
  { id: 'ghost', name: 'Привидение', color: '#ece5ff' },
] as const

export type CharacterId = typeof characters[number]['id']

export function isCharacter(value: unknown): value is CharacterId {
  return characters.some(item => item.id === value)
}

export function characterById(id: CharacterId) {
  return characters.find(item => item.id === id) ?? characters[0]
}
