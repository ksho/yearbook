// The Philadelphia landmarks on the riverbank, as data only; city.ts draws them. Every
// number is in feet from the real building: x from its centre line, y up from the ground.
// So the skyline keeps its true proportions at whatever pixels-per-foot the layout picks.

export type Point = [number, number]

export interface Tower {
  /** Widest extent in feet, centred on x = 0. */
  w: number
  /** The silhouette, closed back to its first point. */
  outline: Point[]
  /** Shapes cut out of the silhouette, open to the sky. */
  holes?: Point[][]
  /** The lines that light up: crowns, chevrons, facets. */
  trim: Point[][]
  /** Lit rectangles, each as left, bottom, right, top. */
  panels: [number, number, number, number][]
  color: string
  /** Red aircraft lights. */
  beacons: Point[]
  /** Its facade is an LED screen. */
  led?: boolean
  /** Only warm windows. */
  warm?: boolean
  /** Width of the part that rises above the rest, if the building is not one block. */
  shaft?: number
  /** No windows above this height. */
  windowsTo?: number
  /** It carries the red letters on a rooftop frame. */
  sign?: boolean
  /** Clock face: centre x, centre y, radius. */
  clock?: [number, number, number]
}

const mirrored = (points: Point[]): Point[] => points.map(([x, y]) => [-x, y])

/** Mirrors the right half of an outline, listed from the ground up, to make the left. */
const symmetric = (half: Point[]): Point[] =>
  half.concat(mirrored(half).reverse())

const box = (x0: number, y0: number, x1: number, y1: number): Point[] => [
  [x0, y0],
  [x0, y1],
  [x1, y1],
  [x1, y0],
  [x0, y0],
]

const chevron = (halfWidth: number, y: number, peak: number): Point[] => [
  [-halfWidth, y],
  [0, peak],
  [halfWidth, y],
]

const ICE = '#cfe4ff'
const AMBER = '#ffc46b'
const VIOLET = '#b79bff'
const BLUE = '#6f9bff'

/** City Hall's tower, up its right side from the roof to the statue's feet. */
const HALL_SIDE: Point[] = [
  [38, 180],
  [38, 300],
  [43, 302],
  [43, 314],
  [37, 316],
  [37, 372],
  [40, 374],
  [36, 386],
  [27, 392],
  [27, 428],
  [30, 430],
  [30, 438],
  [24, 442],
  [20, 468],
  [13, 486],
  [8, 492],
  [8, 503],
]

export type TowerName =
  | 'ctc'
  | 'cc'
  | 'logan'
  | 'bny'
  | 'lib1'
  | 'lib2'
  | 'comm'
  | 'fmc'
  | 'cira'
  | 'psfs'
  | 'hall'

export const TOWERS: Record<TowerName, Tower> = {
  // Comcast Technology Center, 1,121 ft: stepped shaft and the tall lantern
  ctc: {
    w: 186,
    outline: [
      [-93, 0],
      [-93, 800],
      [-66, 800],
      [-66, 915],
      [-34, 915],
      [-34, 1121],
      [6, 1121],
      [6, 965],
      [56, 965],
      [56, 860],
      [93, 860],
      [93, 0],
    ],
    trim: [
      [
        [-14, 900],
        [-14, 1108],
      ],
      [
        [-34, 915],
        [-34, 1121],
        [6, 1121],
        [6, 965],
      ],
      [
        [-66, 800],
        [-66, 915],
        [-34, 915],
      ],
      [
        [6, 965],
        [56, 965],
        [56, 860],
        [93, 860],
      ],
    ],
    panels: [[-28, 925, 0, 1112]],
    color: ICE,
    beacons: [[-14, 1126]],
  },
  // Comcast Center, 974 ft: the glass obelisk with the hollow crown
  cc: {
    w: 150,
    outline: [
      [-75, 0],
      [-75, 872],
      [-60, 872],
      [-60, 974],
      [60, 974],
      [60, 872],
      [75, 872],
      [75, 0],
    ],
    trim: [
      box(-60, 872, 60, 974),
      [
        [-75, 872],
        [75, 872],
      ],
    ],
    panels: [[-54, 880, 54, 968]],
    color: ICE,
    beacons: [],
  },
  // Three Logan Square, 739 ft: the red granite ziggurat
  logan: {
    w: 150,
    outline: symmetric([
      [75, 0],
      [75, 560],
      [62, 560],
      [62, 618],
      [48, 618],
      [48, 668],
      [33, 668],
      [33, 710],
      [16, 710],
      [16, 739],
    ]),
    trim: [
      [
        [-62, 618],
        [-48, 618],
        [-48, 668],
        [-33, 668],
        [-33, 710],
        [-16, 710],
        [-16, 739],
        [16, 739],
        [16, 710],
        [33, 710],
        [33, 668],
        [48, 668],
        [48, 618],
        [62, 618],
      ],
    ],
    panels: [],
    color: '#ff9c8a',
    beacons: [[0, 745]],
  },
  // BNY Mellon Center, 792 ft: the lit pyramid
  bny: {
    w: 152,
    outline: symmetric([
      [76, 0],
      [76, 622],
      [66, 622],
      [66, 650],
      [58, 650],
      [0, 792],
    ]),
    trim: [
      chevron(58, 650, 790),
      [
        [-58, 650],
        [58, 650],
      ],
      [
        [-39, 697],
        [39, 697],
      ],
      [
        [-20, 743],
        [20, 743],
      ],
      [
        [-29, 650],
        [0, 790],
        [29, 650],
      ],
    ],
    panels: [],
    color: AMBER,
    beacons: [],
  },
  // One Liberty Place, 945 ft: stacked chevrons and the needle
  lib1: {
    w: 160,
    outline: symmetric([
      [80, 0],
      [80, 598],
      [68, 598],
      [68, 664],
      [54, 716],
      [54, 730],
      [39, 782],
      [39, 794],
      [24, 838],
      [24, 846],
      [5, 886],
      [2, 945],
    ]),
    trim: [
      chevron(68, 630, 748),
      chevron(54, 694, 804),
      chevron(39, 752, 852),
      chevron(24, 808, 888),
      [
        [0, 888],
        [0, 945],
      ],
    ],
    panels: [],
    color: ICE,
    beacons: [[0, 949]],
  },
  // Two Liberty Place, 848 ft
  lib2: {
    w: 184,
    outline: symmetric([
      [92, 0],
      [92, 584],
      [79, 584],
      [79, 648],
      [61, 706],
      [61, 718],
      [41, 770],
      [41, 780],
      [0, 848],
    ]),
    trim: [chevron(79, 612, 742), chevron(61, 680, 794), chevron(41, 742, 845)],
    panels: [],
    color: ICE,
    beacons: [],
  },
  // Commerce Square, 565 ft: twin towers with the cut-out crowns
  comm: {
    w: 210,
    outline: [
      [-105, 0],
      [-105, 500],
      [-94, 500],
      [-94, 572],
      [-22, 572],
      [-22, 500],
      [-10, 500],
      [-10, 380],
      [10, 380],
      [10, 500],
      [22, 500],
      [22, 572],
      [94, 572],
      [94, 500],
      [105, 500],
      [105, 0],
    ],
    holes: [
      [
        [-58, 512],
        [-36, 536],
        [-58, 560],
        [-80, 536],
      ],
      [
        [58, 512],
        [80, 536],
        [58, 560],
        [36, 536],
      ],
    ],
    trim: [
      [
        [-58, 512],
        [-36, 536],
        [-58, 560],
        [-80, 536],
        [-58, 512],
      ],
      [
        [58, 512],
        [80, 536],
        [58, 560],
        [36, 536],
        [58, 512],
      ],
    ],
    panels: [],
    color: VIOLET,
    beacons: [],
  },
  // FMC Tower, 730 ft: folded glass
  fmc: {
    w: 140,
    outline: [
      [-70, 0],
      [-70, 676],
      [-34, 730],
      [70, 730],
      [70, 0],
    ],
    trim: [
      [
        [-70, 120],
        [-70, 676],
        [-34, 730],
        [70, 730],
      ],
      [
        [-34, 730],
        [-6, 420],
        [-28, 125],
      ],
    ],
    panels: [],
    color: BLUE,
    beacons: [],
  },
  // Cira Centre, 436 ft: the faceted crystal by 30th Street
  cira: {
    w: 176,
    outline: [
      [-66, 0],
      [-86, 250],
      [-44, 436],
      [72, 398],
      [88, 150],
      [70, 0],
    ],
    trim: [
      [
        [-75, 112],
        [-86, 250],
        [-44, 436],
        [72, 398],
        [88, 150],
      ],
      [
        [-44, 436],
        [14, 190],
        [38, 112],
      ],
      [
        [14, 190],
        [88, 150],
      ],
    ],
    panels: [],
    color: VIOLET,
    beacons: [],
    led: true,
  },
  // PSFS, 491 ft with its red rooftop sign
  psfs: {
    w: 150,
    outline: [
      [-75, 0],
      [-75, 120],
      [-58, 120],
      [-58, 436],
      [58, 436],
      [58, 120],
      [75, 120],
      [75, 0],
    ],
    trim: [],
    panels: [],
    color: '#ff3b4e',
    beacons: [],
    sign: true,
  },
  // City Hall, 548 ft to the top of William Penn's hat: four clocks, one statue
  hall: {
    w: 320,
    outline: symmetric([
      [160, 0],
      [160, 118],
      [154, 122],
      [146, 168],
      [116, 168],
      [108, 126],
      [62, 126],
      [62, 152],
      [44, 152],
      [44, 176],
      ...HALL_SIDE,
    ]),
    trim: [HALL_SIDE, mirrored(HALL_SIDE)],
    panels: [
      [-21, 395, -11, 427],
      [-5, 395, 5, 427],
      [11, 395, 21, 427],
    ],
    color: AMBER,
    beacons: [],
    warm: true,
    shaft: 76,
    windowsTo: 300,
    clock: [0, 344, 23],
  },
}

export interface StatuePart {
  points: Point[]
  /** Bronze in the floodlights if left out. */
  color?: string
}

const SHADOW = '#5b2f4e'
const DARK = '#38194a'
const FELT = '#a8654f'
const SKIN = '#f0b676'

/**
 * William Penn, bigger than life, back to front: a hand held out over the city, and in the
 * other the charter of Pennsylvania. He is about 40 px tall, so each part is there to be told
 * from its neighbours rather than looked at.
 */
export const PENN: StatuePart[] = [
  // Plinth
  {
    points: [
      [-11, 503],
      [-11, 506],
      [11, 506],
      [11, 503],
    ],
  },
  // Stockings and shoes
  {
    points: [
      [-6.6, 526],
      [-6.4, 517],
      [-5, 510],
      [-9.6, 508.2],
      [-9.8, 506],
      [-1.6, 506],
      [-1.8, 515],
      [-1, 526],
    ],
  },
  {
    points: [
      [1, 526],
      [1.6, 515],
      [1.6, 506],
      [9.4, 506],
      [9.2, 508.2],
      [5, 510],
      [6.4, 517],
      [6.6, 526],
    ],
  },
  // The arm bent to his hip
  {
    color: SHADOW,
    points: [
      [6, 558],
      [9.6, 556.2],
      [12, 551],
      [14.2, 543.6],
      [12.2, 540],
      [8, 539.4],
      [7, 544],
    ],
  },
  // Coat, and the waistcoat where it falls open
  {
    points: [
      [-13.4, 524],
      [-12, 532],
      [-7.2, 544],
      [-8.2, 550],
      [-9.6, 555.4],
      [-7, 558],
      [-2.4, 559.6],
      [2.4, 559.6],
      [7, 558],
      [9, 555.4],
      [8, 550],
      [7, 544],
      [11.4, 532],
      [12.8, 524],
      [8, 521.8],
      [3.6, 522.6],
      [-3.6, 522.6],
      [-8, 521.8],
    ],
  },
  {
    color: SHADOW,
    points: [
      [-1.8, 556],
      [1.8, 556],
      [1.6, 545],
      [3.4, 522.6],
      [-3.4, 522.6],
      [-1.6, 545],
    ],
  },
  // The charter, rolled up
  {
    color: '#fff0cc',
    points: [
      [6.4, 541.4],
      [8.6, 543.6],
      [17.4, 535.6],
      [15.2, 533.2],
    ],
  },
  // The arm held out: an open hand, and the sleeve with its deep cuff
  {
    color: SKIN,
    points: [
      [-18, 549],
      [-22.6, 549.8],
      [-27, 548.8],
      [-26.8, 547.4],
      [-23.8, 547],
      [-22, 545],
      [-18, 545],
    ],
  },
  {
    points: [
      [-6.6, 558.2],
      [-10, 556.4],
      [-14, 551.4],
      [-19.4, 551],
      [-19.8, 543.2],
      [-13.2, 544.4],
      [-7.6, 549],
    ],
  },
  // Curls to the shoulder, face, and the linen at his throat
  {
    color: DARK,
    points: [
      [-4.4, 566],
      [-6.4, 562],
      [-6.8, 558],
      [-5.4, 555.4],
      [-3, 556.4],
      [-2, 560],
      [2, 560],
      [3, 556.4],
      [5.4, 555.4],
      [6.8, 558],
      [6.4, 562],
      [4.4, 566],
    ],
  },
  {
    color: SKIN,
    points: [
      [-3.2, 566],
      [-3.3, 561.8],
      [-1.8, 558.6],
      [1.8, 558.6],
      [3.3, 561.8],
      [3.2, 566],
    ],
  },
  {
    color: '#ffe6bd',
    points: [
      [-1.6, 558.6],
      [1.6, 558.6],
      [2.2, 554],
      [0, 552.4],
      [-2.2, 554],
    ],
  },
  // The hat: crown, the underside of the brim catching the light, and its top
  {
    color: FELT,
    points: [
      [-5.2, 567],
      [-5, 570.4],
      [-3.8, 572.6],
      [-1.6, 573.4],
      [1.6, 573.4],
      [3.8, 572.6],
      [5, 570.4],
      [5.2, 567],
    ],
  },
  {
    color: '#ffcf82',
    points: [
      [-12.6, 566.2],
      [-7, 565.2],
      [0, 564.8],
      [7, 565.2],
      [12.6, 566.2],
      [7, 567.4],
      [-7, 567.4],
    ],
  },
  {
    color: FELT,
    points: [
      [-12.8, 566.6],
      [-7, 566.2],
      [0, 566],
      [7, 566.2],
      [12.8, 566.6],
      [8, 568],
      [-8, 568],
    ],
  },
]

/**
 * Boathouse Row, one outline per clubhouse. These are not in feet: x is a fraction of the
 * clubhouse's width from its centre, y a fraction of its height.
 */
export const CLUBS: Point[][] = [
  [
    [-0.46, 0],
    [-0.46, 0.5],
    [-0.5, 0.5],
    [0, 1],
    [0.5, 0.5],
    [0.46, 0.5],
    [0.46, 0],
  ],
  [
    [-0.48, 0],
    [-0.48, 0.55],
    [-0.25, 0.86],
    [-0.02, 0.55],
    [0.02, 0.55],
    [0.25, 0.86],
    [0.48, 0.55],
    [0.48, 0],
  ],
  [
    [-0.46, 0],
    [-0.46, 0.78],
    [-0.32, 1.12],
    [-0.18, 0.78],
    [-0.18, 0.56],
    [0.14, 0.56],
    [0.3, 0.8],
    [0.48, 0.5],
    [0.48, 0],
  ],
  [
    [-0.48, 0],
    [-0.48, 0.5],
    [-0.34, 0.84],
    [-0.1, 0.84],
    [-0.1, 0.98],
    [0.1, 0.98],
    [0.1, 0.84],
    [0.34, 0.84],
    [0.48, 0.5],
    [0.48, 0],
  ],
  [
    [-0.45, 0],
    [-0.45, 0.6],
    [-0.1, 0.6],
    [0.13, 0.98],
    [0.45, 0.52],
    [0.45, 0],
  ],
]
