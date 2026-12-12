// Длительная проверка пары и прогон интерфейса могут идти на разных стендах.
export const extended = process.env.MUR_EXTENDED === '1'
export const studioPort = extended ? 4723 : 4713
export const studio = 'http://localhost:' + studioPort
export const mobile = 'https://localhost:' + (studioPort + 1)
