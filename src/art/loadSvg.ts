import { maxDepth, maxNodes, maxSvgBytes, numberList, readVector } from './vector'

const svgNamespace = 'http://www.w3.org/2000/svg'

function size(value: string) {
  if (value.length > 64) {
    throw new Error('Проверьте размер SVG.')
  }
  const values = numberList(value.trim().replace(/px$/, ''))
  if (values.length !== 1 || values[0] <= 0) {
    throw new Error('Укажите положительные размеры SVG в пикселях или задайте viewBox.')
  }
  return values[0]
}

function viewport(root: Element) {
  const box = root.getAttribute('viewBox')
  const width = root.getAttribute('width')
  const height = root.getAttribute('height')
  if (box !== null) {
    if (box.length > 512) {
      throw new Error('Слишком длинная запись viewBox.')
    }
    for (const dimension of [width, height]) {
      if (dimension !== null && dimension !== '100%') {
        size(dimension)
      }
    }

    const values = numberList(box)
    if (values.length !== 4) {
      throw new Error('В viewBox нужны четыре числа.')
    }
    return values
  }
  if (!width || !height) {
    throw new Error('Укажите в SVG viewBox или ширину и высоту.')
  }
  return [0, 0, size(width), size(height)]
}

function validateElement(node: Element) {
  if (node.prefix || (node.namespaceURI !== null && node.namespaceURI !== svgNamespace)) {
    throw new Error('В SVG обнаружено стороннее пространство имён.')
  }
  if (node.attributes.length > 24) {
    throw new Error('Слишком много атрибутов у элемента SVG.')
  }
}

function attributes(node: Element, root = false) {
  const attrs: Record<string, string> = Object.create(null)
  for (const { name, value, namespaceURI } of node.attributes) {
    if (root && name === 'xmlns' && value === svgNamespace) continue
    if (namespaceURI) {
      throw new Error('Атрибуты с пространством имён, включая xlink, запрещены.')
    }
    if (root) {
      if (['viewBox', 'width', 'height'].includes(name)) continue
      if (name === 'version' && ['1.0', '1.1', '2.0'].includes(value)) continue
    }
    if (node.tagName === 'g' && name === 'id') continue
    attrs[name] = value
  }
  return attrs
}

// XML существует только в отдельном документе. Никакие DOM-узлы загрузки
// не переходят в сцену. Проекция проверяется тем же кодом, что данные на диске.
function extract(root: Element) {
  const [x, y, width, height] = viewport(root)
  const common = attributes(root, true)
  let count = 0
  function collect(parent: Element, depth: number): unknown[] {
    const children = []
    for (const item of parent.childNodes) {
      if (item.nodeType === Node.COMMENT_NODE ||
          (item.nodeType === Node.TEXT_NODE && !item.textContent?.trim())) continue
      if (item.nodeType !== Node.ELEMENT_NODE || !['svg', 'g'].includes(parent.tagName)) {
        throw new Error('Текст и вложенные данные SVG запрещены. Преобразуйте текст в контуры.')
      }
      if (++count > maxNodes || depth > maxDepth) {
        throw new Error('В SVG допускается до 512 элементов и 12 уровней вложенности.')
      }

      const element = item as Element
      validateElement(element)
      const tag = element.tagName
      const attrs = attributes(element)
      const nested = collect(element, depth + 1)
      const name = element.getAttribute('id')
      children.push(tag === 'g'
        ? { tag, attrs, children: nested, ...(name === null ? {} : { name }) }
        : { tag, attrs })
    }
    return children
  }

  const content = collect(root, 1)
  const children = Object.keys(common).length ? [{ tag: 'g', attrs: common, children: content }] : content
  return readVector({ kind: 'svg', x, y, width, height, children })
}

export async function loadSvg(file: File) {
  if (file.size > maxSvgBytes) {
    throw new Error('Сократите размер SVG до 512 КиБ.')
  }

  let source: string
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
  } catch {
    throw new Error('Не удалось прочитать SVG. Сохраните файл в UTF-8.')
  }
  // Отсекаем DTD, объявления сущностей и обработку таблиц стилей до XML-парсера.
  const body = source.replace(/^<\?xml\s+[^?]*\?>/, '')
  if (/<\?|<!DOCTYPE|<!ENTITY/i.test(body)) {
    throw new Error('Инструкции XML, DTD и объявления сущностей в SVG запрещены.')
  }
  const doc = new DOMParser().parseFromString(source, 'image/svg+xml')
  const root = doc.documentElement
  if (root.tagName !== 'svg' || doc.doctype || doc.getElementsByTagNameNS('*', 'parsererror').length) {
    throw new Error('Не удалось прочитать SVG. Проверьте разметку и корневой элемент svg.')
  }
  validateElement(root)
  return extract(root)
}
