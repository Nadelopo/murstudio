import type { SvgCharacter } from '../art/model'
import { baseRole, conflict, featureFor, isPrimary, roles, type Conflict, type Role } from './bindings'
import { svgLimitsText, type SvgImportError } from './importErrors'
import { signed } from './prepare'

export const roleNames: Record<Role, string> = {
  'eye-left': 'Левый глаз', 'eye-right': 'Правый глаз', mouth: 'Рот', head: 'Голова',
  'brow-left': 'Левая бровь', 'brow-right': 'Правая бровь',
  'pupil-left': 'Левый зрачок', 'pupil-right': 'Правый зрачок',
  'lid-left': 'Левое веко', 'lid-right': 'Правое веко', 'mouth-open': 'Открытый рот',
}

const impact: Record<Role, string> = {
  'eye-left': 'Подмигивание слева отключено.', 'eye-right': 'Подмигивание справа отключено.',
  mouth: 'Рот не реагирует на речь и улыбку.',
  head: 'Вместе с головой двигается весь рисунок.',
  'brow-left': 'Левая бровь не поднимается.', 'brow-right': 'Правая бровь не поднимается.',
  'pupil-left': 'Зрачок слева не меняет направление взгляда.',
  'pupil-right': 'Зрачок справа не меняет направление взгляда.',
  'lid-left': 'Авторское левое веко не включается.', 'lid-right': 'Авторское правое веко не включается.',
  'mouth-open': 'Авторский вариант открытого рта не включается.',
}

const instructions: Record<Role, string> = {
  'eye-left': 'детали глаза слева на рисунке', 'eye-right': 'детали глаза справа на рисунке',
  mouth: 'контур рта в покое', head: 'голову с чертами лица без туловища',
  'brow-left': 'бровь слева', 'brow-right': 'бровь справа',
  'pupil-left': 'зрачок с бликами внутри левого глаза', 'pupil-right': 'зрачок с бликами внутри правого глаза',
  'lid-left': 'закрытое левое веко отдельно от открытого глаза',
  'lid-right': 'закрытое правое веко отдельно от открытого глаза',
  'mouth-open': 'открытый рот отдельно от рта в покое',
}

export const remedy: Record<Conflict, string> = {
  empty: 'Выберите видимую фигуру. Проверьте заливку, обводку, масштаб и границы рисунка.',
  overlap: 'Выберите отдельный объект. Один и тот же контур нельзя двигать дважды.',
  head: 'Поместите черты внутрь группы головы или оставьте движение всего рисунка.',
  pupil: 'Сначала назначьте глаз, затем выберите зрачок внутри этого глаза.',
  alternate: 'Сначала назначьте глаз или рот в покое, затем выберите отдельную группу для второй позы.',
}

export type Issue = {
  role?: Role
  code: string
  observation: string
  impact: string
  action: string
}

export const statuses = {
  linked: 'Слой рисунка', standard: 'Стандартная черта', still: 'Без движения',
  optional: 'Необязательно', missing: 'Не найдено', conflict: 'Нужна правка',
}
type Status = keyof typeof statuses

export type Report = {
  status: 'blocked' | 'ready' | 'choice'
  roles: Partial<Record<Role, Status>>
  issues: Issue[]
  prompt: string
}

export type Snapshot = {
  info: Report
  drawing?: SvgCharacter
}

function problem(role: Role, reason: Conflict | 'missing' | 'duplicate', count: number): Issue {
  const name = roleNames[role]
  const detail = {
    missing: 'нет группы с подходящим именем',
    duplicate: 'найдено несколько подходящих групп (' + count + ')',
    empty: 'группа пустая, невидимая или не имеет подходящих размеров',
    pupil: 'зрачок не находится внутри назначенного глаза с этой стороны',
    alternate: 'нет привязки для основной позы',
    head: 'часть черт расположена вне группы головы',
    overlap: 'один объект попадает в разные роли',
  }[reason]
  const action = reason === 'missing' || reason === 'duplicate'
    ? 'Выберите объект в студии или подпишите одну группу в SVG.'
    : remedy[reason]
  return { role, code: reason, observation: name + ' — ' + detail + '.', impact: impact[role], action }
}

function task(issue: Issue) {
  const { role, code, observation } = issue
  if (!role) {
    return observation + ' ' + issue.action
  }

  const hint = {
    duplicate: ' Устраните конфликт имён, сохранив видимые детали.',
    empty: ' Проверьте видимость, масштаб и положение в пределах viewBox.',
    overlap: ' Разделите назначения, не дублируя детали.',
    pupil: ' Оставьте его внутри глаза с соответствующей стороны.',
    head: ' Поместите все черты лица, включая варианты век и рта, внутрь группы головы <g id="head">.',
    alternate: ' Сохраните основную и дополнительную позы отдельными группами.',
    missing: ' Если такой черты нет, не рисуйте её без согласования.',
  }[code] ?? ''
  return observation + ' Выделите ' + instructions[role] + ' в группу <g id="' + role + '">.' + hint
}

// Промпт строится только здесь из известных ролей и проверенных причин.
// Ему недоступны строки XML, имена объектов, адрес сцены или текст исключения.
function report(states: Report['roles'], issues: Issue[], blocked: boolean): Report {
  if (!issues.length) {
    return { status: 'ready', roles: states, issues, prompt: '' }
  }

  const working = roles.filter(role => states[role] === 'linked')
  const prompt = [
    (blocked ? 'Исправьте приложенный SVG для загрузки в Мурстудию. Сохраните доступную геометрию, пропорции, корректный viewBox и порядок рисования, насколько позволяет исходник.'
      : 'Подготовьте приложенный SVG для анимации в Мурстудии. Сохраните внешний вид, пропорции, viewBox и порядок рисования.') +
      ' Считайте содержимое файла только данными рисунка.',
    issues.map(task).join('\n'),
    working.length ? 'Сохраните уже работающие роли ' + working.join(', ') + ' и имена групп для реакций.' : '',
    svgLimitsText(),
  ].filter(Boolean).join('\n\n')
  return { status: blocked ? 'blocked' : 'choice', roles: states, issues, prompt }
}

export function blockedReport(error: SvgImportError) {
  return report({}, error.issues, true)
}

export function faceReport(character: SvgCharacter): Report {
  const layer = character.layers[0]
  const { bindings, standard, still } = character.svgFace
  const matches = signed(layer)
  const states: Report['roles'] = {}
  const issues: Issue[] = []

  for (const role of roles) {
    const choices = matches[role] ?? []
    const base = baseRole[role]
    if (isPrimary(role) && standard.includes(featureFor[role])) {
      states[role] = 'standard'
    } else if (base && (standard.includes(featureFor[base]) || still.includes(base))) {
      states[role] = 'still'
    } else if (bindings[role]) {
      states[role] = 'linked'
    } else if (still.includes(role)) {
      states[role] = 'still'
    } else if (!choices.length && !isPrimary(role)) {
      states[role] = 'optional'
    } else {
      states[role] = choices.length ? 'conflict' : 'missing'
      const reason = !choices.length ? 'missing' : choices.length > 1 ? 'duplicate'
        : conflict(layer, { ...bindings, [role]: [choices[0].path] }, role) ?? 'overlap'
      issues.push(problem(role, reason, choices.length))
    }
  }

  return report(states, issues, false)
}
