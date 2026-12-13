// Эти же пределы применяют загрузчик и проверка описания на сервере.
export const maxSvgBytes = 512 * 1024
export const maxNodes = 512
export const maxDepth = 12
export const maxSegments = 4096
export const maxAttributes = 24
export const maxGeometryLength = 65_536
export const maxAttributeLength = 512
export const maxCoordinate = 16_384
export const maxDimension = 4096
export const minDimension = .01
export const maxTransforms = 8
export const maxScale = 100
export const maxGroupName = 40
export const maxStrokeWidth = 4096

const sizeLimit = `${maxSvgBytes / 1024} КиБ`
const dimensions = `от ${String(minDimension).replace('.', ',')} до ${maxDimension}`
const transforms = `до ${maxTransforms} преобразований translate, rotate или scale на элемент. Общий масштаб не должен превышать ${maxScale}`
const groupNames = `Задавайте уникальные id только группам g. Начните с латинской буквы, затем используйте латинские буквы, цифры, дефис или подчёркивание, всего до ${maxGroupName} знаков. Имя hero зарезервировано.`

export function svgLimitsText() {
  return [
    `Верните один SVG в UTF-8 до ${sizeLimit}. Задайте размеры viewBox ${dimensions} по каждой стороне.`,
    'Используйте группы g и фигуры path, rect, circle, ellipse, polygon, polyline, line с однотонными заливками и обводками.',
    groupNames,
    `Пределы — ${maxNodes} узлов, ${maxDepth} уровней вложенности, суммарно ${maxSegments} сегментов и точек.`,
    `На элемент допускается до ${maxAttributes} атрибутов. Длина d и points до ${maxGeometryLength} знаков, остальных параметров фигур до ${maxAttributeLength}.`,
    `Координаты в пределах ±${maxCoordinate}. Допустимо ${transforms}.`,
    'Работайте без обращения к внешним ресурсам. Исключите DTD, скрипты, обработчики событий, CSS, ссылки, изображения, текст, анимацию, фильтры и градиенты.',
  ].join(' ')
}

// В отчёт и промпт не попадают имена файлов, теги, атрибуты или тексты
// исключений из разбираемого документа. У каждого кода есть своё действие.
const problems = {
  size: [`Размер SVG превышает ${sizeLimit}.`, `Сократите файл до ${sizeLimit}.`],
  encoding: ['Кодировка SVG не соответствует UTF-8.', 'Сохраните файл в UTF-8 и проверьте объявление кодировки.'],
  directive: ['Инструкции XML, DTD и объявления сущностей запрещены.', 'Удалите директивы и замените ссылки на сущности обычными значениями.'],
  xml: ['Ошибка XML в SVG.', 'Исправьте разметку XML, проверьте кавычки и парные теги.'],
  root: ['У документа отсутствует корневой элемент svg.', 'Экспортируйте рисунок с одним корневым элементом svg.'],
  viewport: ['Размеры SVG или viewBox отсутствуют или неверны.', `Задайте в viewBox начало координат и положительные размеры ${dimensions} по каждой стороне. Удалите неверные width и height.`],
  namespace: ['В SVG есть служебные пространства имён или префиксы.', 'Уберите сторонние пространства имён и атрибуты с префиксами.'],
  nodes: [`В SVG больше ${maxNodes} узлов.`, `Сократите число групп и фигур до ${maxNodes}.`],
  depth: [`Вложенность SVG превышает ${maxDepth} уровней.`, 'Упростите вложенность групп, сохранив преобразования.'],
  segments: [`В SVG больше ${maxSegments} сегментов и точек.`, 'Упростите контуры и сократите число опорных точек.'],
  attributes: ['У элемента SVG слишком много атрибутов.', `Оставьте до ${maxAttributes} атрибутов у каждого элемента.`],
  length: ['Слишком длинное значение атрибута SVG.', `Сократите d и points до ${maxGeometryLength} знаков, остальные значения до ${maxAttributeLength}.`],
  attribute: ['Неподдерживаемый атрибут SVG или его значение.', 'Уберите служебные атрибуты, проверьте параметры фигур, заливок и обводок.'],
  element: ['В SVG есть неподдерживаемый элемент.', 'Замените неподдерживаемые элементы группами и простыми фигурами.'],
  structure: ['Нарушена структура SVG.', 'Вкладывайте фигуры только в корневой svg или группы g.'],
  empty: ['В SVG нет фигур.', 'Добавьте геометрию рисунка.'],
  id: ['Атрибут id задан вне группы g.', 'Перенесите id с фигуры на содержащую её группу g. Уберите id у корневого svg.'],
  name: ['Неверный формат id группы.', `Начните id с латинской буквы. Допускаются буквы латиницы, цифры, дефис и подчёркивание, всего до ${maxGroupName} знаков.`],
  reserved: ['В SVG есть группа с зарезервированным id hero.', 'Переименуйте группу hero. Это имя обозначает всего персонажа.'],
  duplicate: ['В SVG повторяется id группы.', 'Задайте каждой группе уникальный id, сохранив имена целей реакций.'],
  script: ['В SVG есть скрипт или атрибут с префиксом on.', 'Удалите скрипты, обработчики событий и другие атрибуты с префиксом on.'],
  style: ['В SVG есть стили CSS или классы.', 'Задайте оформление атрибутами фигур, удалите CSS и классы.'],
  link: ['Рисунок содержит ссылки или обращения к ресурсам.', 'Замените внутренние ссылки фигурами из этого SVG. Удалите href, use и url(), не открывая внешние адреса.'],
  gradient: ['В SVG есть элементы градиента.', 'Замените градиенты однотонными заливками и обводками.'],
  filter: ['В SVG есть фильтр.', 'Удалите фильтры, передайте эффект простыми фигурами.'],
  mask: ['В SVG есть маска или обрезка.', 'Примените обрезку к контурам, удалите маски и области отсечения.'],
  image: ['В SVG есть изображение.', 'Замените изображения векторными контурами.'],
  text: ['В SVG есть текст.', 'Преобразуйте текст в контуры.'],
  foreign: ['В SVG есть вставка сторонней разметки.', 'Уберите foreignObject и вложенный HTML.'],
  animation: ['В SVG есть встроенная анимация.', 'Удалите анимацию, оставьте статичный рисунок.'],
  path: ['Некорректный контур d в SVG.', 'Проверьте команды контура, число и порядок координат.'],
  points: ['Некорректный список точек в SVG.', 'Укажите пары координат для каждой точки многоугольника или ломаной.'],
  shape: ['Параметры фигуры SVG неполны или неверны.', 'Проверьте размеры фигур, радиусы и наличие d или points у контуров.'],
  number: ['В SVG есть недопустимое число.', `Укажите числа без единиц измерения, координаты в пределах ±${maxCoordinate}.`],
  opacity: ['Недопустимая непрозрачность SVG.', 'Укажите значения opacity, fill-opacity и stroke-opacity от 0 до 1.'],
  stroke: ['Недопустимая толщина обводки SVG.', `Укажите stroke-width от 0 до ${maxStrokeWidth}.`],
  paint: ['Неподдерживаемый цвет заливки или штриха SVG.', 'Используйте однотонные цвета, например #ffcc77, или none.'],
  transform: ['Неподдерживаемое преобразование SVG.', `Используйте ${transforms}.`],
} as const

export type SvgImportCode = keyof typeof problems
export type SvgImportIssue = {
  code: SvgImportCode
  observation: string
  impact: string
  action: string
}

export class SvgImportError extends Error {
  readonly issues: SvgImportIssue[]

  constructor(problem: SvgImportCode | Set<SvgImportCode>, size?: number) {
    const codes = typeof problem === 'string' ? [problem] : [...problem]
    const issues = codes.map(code => {
      const [observation, action] = problems[code]
      const measured = code === 'size' && size !== undefined && Number.isSafeInteger(size) && size > maxSvgBytes
      return {
        code,
        observation: measured ? `Размер файла ${size} байт превышает ${sizeLimit}.` : observation,
        impact: 'Слои не проверены. Примерка и применение недоступны.',
        action,
      }
    })
    super(issues.map(issue => issue.observation + ' ' + issue.action).join(' '))
    this.name = 'SvgImportError'
    this.issues = issues
  }
}
