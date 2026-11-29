// Deliberately deterministic CSS color subset: named colors, hex, rgb(a),
// hsl(a), and the puzzle format's `background` token. No browser CSS parser,
// variables, URL values, expressions, escapes, or contextual CSS keywords.
const NAMED_COLORS = new Set(`aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen transparent`.split(' '))
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/
function numeric(value: string, percentOnly = false): boolean {
  if (value.endsWith('%')) return NUMBER.test(value.slice(0, -1)) && Number.isFinite(Number(value.slice(0, -1)))
  return !percentOnly && NUMBER.test(value) && Number.isFinite(Number(value))
}

export function isSafePuzzleColor(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 256) return false
  if (value === 'background') return true
  const color = value.trim().toLowerCase()
  if (NAMED_COLORS.has(color) || /^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/.test(color)) return true
  const match = /^(rgb|rgba|hsl|hsla)\(([^()]*)\)$/.exec(color)
  if (!match) return false
  const body = match[2].trim()
  let channels: string[]
  let alpha: string | undefined
  if (body.includes(',')) {
    channels = body.split(',').map((part) => part.trim())
    if (channels.length === 4) alpha = channels.pop()
    if (channels.length !== 3) return false
  } else {
    const parts = body.split('/')
    if (parts.length > 2) return false
    channels = parts[0].trim().split(/\s+/)
    if (parts.length === 2) alpha = parts[1].trim()
  }
  if (channels.length !== 3 || (alpha !== undefined && !numeric(alpha))) return false
  if (match[1].startsWith('rgb')) {
    if (!channels.every((channel) => numeric(channel))) return false
    // Legacy comma RGB requires all three channels to use the same unit.
    return !body.includes(',') || channels.every((channel) => channel.endsWith('%') === channels[0].endsWith('%'))
  }
  const hue = channels[0].replace(/(?:deg|grad|rad|turn)$/, '')
  return numeric(hue) && !hue.endsWith('%') && channels.slice(1).every((channel) => numeric(channel, true))
}
