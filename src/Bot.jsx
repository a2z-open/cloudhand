const sprites = [
  [
    '..................',
    '.......oooo.......',
    '......ollhhooo....',
    '....oolllhhlllo...',
    '...ollllllllhlloo.',
    '.oollllllllllllllo',
    'ohlllllelllellllho',
    'ollllppelllelppllo',
    '.olllllllsllllllo.',
    '..oohlllssllllho..',
    '....ooooohhoooo...',
    '.....offo.ofoo....',
    '......oo...oo.....',
    '..................',
  ],
  [
    '..................',
    '....oo.....oo.....',
    '...ohho...ohho....',
    '..ohlllooolllho...',
    '..olllllllllllo...',
    '.oollllllllllloo..',
    'oooloooooloooooloo',
    '.ollosleooelssollo',
    '.ollolheooehllollo',
    '..oloooossooooolo.',
    '...ohlllhhlllhoo..',
    '....oooooooooo....',
    '.....ofoo.ofoo....',
    '..................',
  ],
  [
    '........ss........',
    '........so........',
    '........o.........',
    '....oooooooooo....',
    '...ohhhhhlllllo...',
    '...ollllllllllo...',
    '.oooffffffffllooo.',
    '.ohoflleffleffoho.',
    '.oloflleffleffolo.',
    '..oofffffffflloo..',
    '...ollllsslllho...',
    '....oooooooooo....',
    '.....ofoo.ofoo....',
    '..................',
  ],
];

const palette = {
  o: ['outline', 'color-mix(in srgb, currentColor 48%, #342b46)'],
  l: ['light', 'color-mix(in srgb, currentColor 21%, #f9f0e8)'],
  h: ['shine', '#fff3e1'],
  e: ['eyes', '#34283f'],
  s: ['spark', '#e7aa87'],
  p: ['cheeks', '#dda1a8'],
  f: ['shade', 'color-mix(in srgb, currentColor 77%, #4b3b60)'],
};

const paths = sprites.map(sprite => {
  const colors = {};
  sprite.forEach((row, y) => {
    Array.from(row).forEach((pixel, x) => {
      if (pixel === '.') return;
      colors[pixel] = (colors[pixel] || '') + `M${x} ${y}h1v1h-1z`;
    });
  });
  return Object.entries(colors);
});

export function Bot({ variant = 0, size = 28 }) {
  return (
    <svg width={size} height={size} viewBox="-1 -2 20 18" aria-hidden="true" className="bot" shapeRendering="crispEdges">
      {paths[variant % paths.length].map(([pixel, path]) => {
        const [name, color] = palette[pixel];
        return <path key={pixel} className={`bot-${name}`} fill={color} d={path} />;
      })}
    </svg>
  );
}

export function CloudMark() {
  return <img className="cloud-mark" src="/favicon.svg" alt="" width="40" height="40" draggable="false" />;
}
