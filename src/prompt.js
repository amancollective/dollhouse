// The instructions sent with each photo. They ask for furniture and decor only:
// the room itself (walls, windows, floors, ceilings, fixtures, views and any
// damage) must stay exactly as it is, because buyers rely on the photo.

export const ROOMS = {
  living: 'living room', bedroom: 'bedroom', dining: 'dining room', office: 'home office',
  kitchen: 'kitchen', kids: 'child\'s bedroom', nursery: 'nursery', patio: 'patio or deck',
};
export const STYLES = {
  modern: 'modern: clean lines, neutral colours, low-profile sofa, simple art',
  scandinavian: 'Scandinavian: light wood, white and soft grey textiles, plants, airy and uncluttered',
  traditional: 'traditional: classic wood furniture, warm tones, rugs, table lamps',
  midcentury: 'mid-century modern: walnut wood, tapered legs, mustard and teal accents',
  coastal: 'coastal: whites and soft blues, natural textures, linen and rattan',
  industrial: 'industrial: leather, black metal, reclaimed wood, Edison-style lamps',
  farmhouse: 'modern farmhouse: white oak, black accents, cosy textiles',
};

/** The instructions for one photo. notes are the user's own extra wishes. */
export function stagingPrompt({ room, style, notes = '' }) {
  if (!ROOMS[room]) throw new Error('Choose a room type.');
  if (!STYLES[style]) throw new Error('Choose a style.');
  const extra = String(notes).replace(/\s+/g, ' ').trim().slice(0, 300);
  return [
    `Virtually stage this empty ${ROOMS[room]} for a real estate listing photo.`,
    `Add furniture and decor in a ${STYLES[style]} style, sized to fit the room and placed the way a professional stager would.`,
    'Keep the room itself exactly as it is: do not change, move, add or remove walls, doors, windows, window frames, floors, ceilings, light fixtures, outlets, built-in cabinets, fireplaces, stairs, the view through windows, or any marks or damage.',
    'Keep the same camera position, lens, framing, perspective and natural lighting. Do not make the room look bigger, brighter or newer than it is.',
    'The result must look like a real photograph of the same room with furniture in it.',
    extra ? `The client also asks: ${extra} (only if it can be done without changing the room itself).` : '',
  ].filter(Boolean).join(' ');
}
