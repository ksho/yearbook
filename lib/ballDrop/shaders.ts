// The GLSL behind the ball drop. Everything here is a function of time and a few numbers from
// engine.ts, so nothing is simulated or uploaded per particle: a flake, a spark or a lit
// window works out where it is and how bright from its own random seeds.
//
// One blend mode serves every shader. Colours leave premultiplied, and a glow is simply a
// colour with zero alpha, which the same equation adds instead of covering.

export const MAX_RIPPLES = 6

const COMMON = `#version 300 es
precision highp float;
precision highp int;
layout(std140) uniform Frame {
  vec2 size;          // canvas, CSS px
  float time;
  float wordsShown;   // 1 while the field is up, 0 once the ball is falling
  vec2 ball;
  float radius;
  float spin;
  float bank;         // y of the river's edge
  float poleX;
  float topY;
  float mode;         // 0 idle, 1 checking, 2 falling, 3 landed
  float since;        // seconds in this mode
  float wrong;        // seconds since the last wrong guess
  float charge;       // 0-1, how much has been typed
  float leadHue;      // the colour the whole scene is leaning towards
  vec2 land;          // where the ball comes to rest
  float wide;
  vec4 ripples[${MAX_RIPPLES}]; // direction on the ball, seconds since the keystroke (-1: none)
};
layout(std140) uniform View {
  vec4 proj;          // CSS px to clip space
  float pointScale;   // CSS px to this target's px
};
const float PI = 3.14159265;
vec4 place(vec2 p) { return vec4(p * proj.xy + proj.zw, 0., 1.); }
vec3 hsl(float h, float s, float l) {
  vec3 k = mod(vec3(0., 8., 4.) + h * 12., 12.);
  return l - s * min(l, 1. - l) * clamp(min(k - 3., 9. - k), -1., 1.);
}
vec3 vivid(float h) { return hsl(fract(h), .96, .66); }
bool wild() { return mode > 1.5; }
bool landed() { return mode > 2.5; }
`

const VERT = `${COMMON}
const vec4 AWAY = vec4(2., 2., 0., 1.);
vec2 corner() { return vec2(gl_VertexID & 1, gl_VertexID >> 1); }
`

const FRAG = `${COMMON}
out vec4 color;
`

// A geodesic ball's worth of maths, shared by the facets and the glints on them.
const BALL = `
const float TILT = .32;
vec3 turn(vec3 p) {
  float c = cos(spin), s = sin(spin);
  float x = p.x * c + p.z * s, z = p.z * c - p.x * s;
  return vec3(x, p.y * cos(TILT) - z * sin(TILT), p.y * sin(TILT) + z * cos(TILT));
}
float lit(vec3 n, float seed) {
  if (wrong < 1.1) return wrong < .5 ? (sin(wrong * 25.) > 0. ? .75 : .08) : .12 + .2 * (wrong - .5);
  float v = .17 + (wild() ? .05 : .3 * charge) + .5 * pow(.5 + .5 * sin(time * 1.5 + seed * 60.), 8.);
  float k = 0.;
  for (int i = 0; i < ${MAX_RIPPLES}; i++) {
    vec4 r = ripples[i];
    if (r.w < 0.) continue;
    float d = acos(clamp(dot(n, r.xyz), -1., 1.)) - r.w * 3.4;
    k = max(k, exp(-d * d / .05 - r.w * 1.3));
  }
  v += .75 * k;
  if (mode == 1.) v += .65 * max(0., sin(n.y * 5. - time * 13.));
  if (mode == 2.) { float w = max(0., sin(n.y * 6. + time * 13. + seed)); v += .12 + .62 * w * w; }
  if (landed()) { float w = max(0., sin(time * 7. + seed * 60.)); v += .5 * exp(-since * 2.2) + .22 + .42 * w * w * w; }
  return clamp(v, 0., 1.);
}
`

/** A plain rectangle in CSS px, handing the fragment shader its position. */
const RECT_VERT = `${VERT}
uniform vec4 rect;
out vec2 p;
void main() { p = rect.xy + corner() * rect.zw; gl_Position = place(p); }
`

export interface ShaderSource {
  vert: string
  frag: string
}

// Night sky, drifting cloud, the ball's glow on it, and the light beams once it lands. One
// opaque pass, so the largest area on screen is painted once.
const sky: ShaderSource = {
  vert: RECT_VERT,
  frag: `${FRAG}
uniform sampler2D clouds;
in vec2 p;
float hash(vec2 q) { return fract(sin(dot(q, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  float t = clamp(p.y / bank, 0., 1.);
  vec3 c = vec3(.012, .008, .102);
  c = mix(c, vec3(.059, .039, .247), smoothstep(0., .3, t));
  c = mix(c, vec3(.169, .071, .408), smoothstep(.3, .52, t));
  c = mix(c, vec3(.361, .122, .549), smoothstep(.52, .7, t));
  c = mix(c, vec3(.659, .208, .498), smoothstep(.7, .86, t));
  c = mix(c, vec3(1., .478, .369), smoothstep(.86, 1., t));

  float v = (p.y - size.y * .02) / (bank * .86);
  if (v > 0. && v < 1.) {
    float cloud = texture(clouds, vec2((p.x + time * 7.) / max(size.x * 1.5, 900.), v)).r;
    float amount = .42 + (landed() ? .35 * exp(-since * .5) : 0.);
    c += vec3(.886, .471 + .235 * (1. - v), .925) * cloud * amount;
  }

  vec2 q = p - ball;
  float away = length(q);
  float halo = max(0., 1. - away / (radius * 4.6));
  halo *= halo;
  if (wrong < 1.1) c += vec3(1., .165, .267) * halo * .35;
  else c += (wild() ? vivid(leadHue) * .6 : vec3(.42, .27, 1.) * (.3 + .25 * charge)) * halo;

  if (landed()) {
    float turnBy = atan(q.y, q.x) - time * .13;
    float slot = turnBy / (2. * PI) * 12.;
    float i = mod(floor(slot), 12.);
    float off = abs(fract(slot) - .5) * 2. * PI / 12.;
    float beam = 1. - smoothstep(0., (.09 + .05 * sin(time * 1.3 + i * 2.)) * 1.5, off);
    float reach = max(0., 1. - away / (length(size) * .8));
    float pick = mod(i, 4.);
    vec3 tint = pick < .5 ? vec3(.54, .42, 1.) : pick < 1.5 ? vec3(1., .416, .757) : pick < 2.5 ? vec3(.294, .722, 1.) : vec3(1., .851, .541);
    c += tint * beam * reach * .55 * exp(-since * .22);
  }
  // Eight bits a channel is not enough for a gradient this long; the noise hides the steps.
  c += (hash(gl_FragCoord.xy) - .5) / 170.;
  color = vec4(c, 1.);
}`,
}

/** A texture in a rectangle, less its top `skip`: the city, the PSFS sign. */
const image: ShaderSource = {
  vert: `${VERT}
uniform vec4 rect;
uniform float skip;
out vec2 uv;
void main() {
  vec2 c = corner();
  uv = vec2(c.x, mix(skip, 1., c.y));
  gl_Position = place(rect.xy + c * rect.zw);
}`,
  frag: `${FRAG}
uniform sampler2D picture;
uniform float opacity;
in vec2 uv;
void main() { color = texture(picture, uv) * opacity; }`,
}

/** Stars, riverbank lamps and aircraft lights. */
const points: ShaderSource = {
  vert: `${VERT}
layout(location = 0) in vec4 a; // x, y, kind (0 star, 1 lamp, 2 beacon), seed
out vec4 tint;
void main() {
  float s = a.w, r;
  if (a.z < .5) {
    float high = 1. - a.y / (bank * .62);
    r = 1. + s * .5;
    float twinkle = .75 + .25 * sin(time * (.6 + s * 2.) + s * 90.);
    tint = vec4(vec3(1.), (.15 + .65 * fract(s * 7.3)) * high * twinkle);
  } else if (a.z < 1.5) {
    r = 7.;
    tint = vec4(1., .81, .54, wrong < 1. ? .05 : .7);
  } else {
    r = 6.;
    tint = vec4(1., .13, .19, .25 + .75 * pow(max(0., sin(time * 2.6 + s * 1.7)), 6.));
  }
  gl_PointSize = max(1., 2. * r * pointScale);
  gl_Position = place(a.xy);
}`,
  frag: `${FRAG}
in vec4 tint;
void main() {
  float d = length(gl_PointCoord - .5) * 2.;
  float f = max(0., 1. - d);
  float core = 1. - smoothstep(.1, .34, d);
  color = vec4((tint.rgb * f * f + core * .8) * tint.a, 0.);
}`,
}

/** Every lit window. The whole city's lighting is decided here, per window, per frame. */
const windows: ShaderSource = {
  vert: `${VERT}
layout(location = 0) in vec4 a; // x, y, floor seed, seed
layout(location = 1) in vec3 b; // seed, tint, flags
uniform vec2 pane;
flat out vec4 tint;
void main() {
  float s = a.z, t = a.w, r = b.x;
  bool led = mod(b.z, 2.) > .5, behindWords = b.z > 1.5;
  vec3 c = b.y < .5 ? vec3(1., .824, .604) : b.y < 1.5 ? vec3(.859, .902, 1.) : vec3(1., .706, .369);
  float d = distance(a.xy, vec2(poleX, topY)), v;
  if (wrong < 1.5) {
    v = wrong < .22 ? (sin(wrong * 26.) > 0. ? .5 : 0.) : wrong > .75 + r * .6 && s < .27 ? .5 : 0.;
  } else if (mode == 2.) {
    float w = max(0., sin(d * .022 - time * 8. + r * .7));
    v = .12 + .95 * w * w;
    if (s < .5) c = vivid(floor(d * .035 - time * 9.) / 24.);
    if (s > .6) v *= .25;
    v *= min(1., .4 + since * 1.2);
  } else if (landed()) {
    v = (s < .62 ? .55 : .15) + .45 * sin(time * 5. + r * 40.);
    if (r < .45) c = vivid(floor(r * 90. + time * 3.) / 24.);
  } else {
    v = s < .25 + .33 * charge ? .34 + .5 * t : 0.;
    if (led && s < .62) {
      v = .3 + .4 * (.5 + .5 * sin(a.y * .09 + time * 1.4 + a.x * .05));
      c = vivid((17. + 2.9 * (.5 + .5 * sin(time * .5 + a.y * .03))) / 24.);
    }
    for (int i = 0; i < ${MAX_RIPPLES}; i++) {
      float age = ripples[i].w, ring = d - age * 620.;
      if (age >= 0.) v += .9 * exp(-ring * ring / 2600. - age * 1.1);
    }
    if (mode == 1.) v += .5 * max(0., sin(d * .03 - time * 12.));
  }
  if (behindWords) v *= mix(1., .22, wordsShown);
  v = min(1., v);
  tint = vec4(c * v, v);
  gl_Position = v < .04 ? AWAY : place(a.xy + corner() * pane);
}`,
  frag: `${FRAG}
flat in vec4 tint;
void main() { color = tint; }`,
}

/** Neon: rooflines, chevrons, bridge cables, and Boathouse Row as strings of bulbs. */
const pieces: ShaderSource = {
  vert: `${VERT}
layout(location = 0) in vec4 ends;   // a, b
layout(location = 1) in vec4 beside; // the points before a and after b
layout(location = 2) in vec4 paint;  // rgb, hue
layout(location = 3) in vec3 info;   // kind, distance along, group
flat out vec4 segment;
flat out vec4 neighbours;
flat out vec4 tint;
flat out vec2 kind;
out vec2 p;
const float REACH = 8.;
void main() {
  bool row = info.z > 999.;
  float i = mod(info.z, 1000.), on = 1.;
  bool out_ = wrong < 1.5;
  if (out_) on = wrong < .22 ? (sin(wrong * 26.) > 0. ? .6 : .05) : wrong > .8 + mod(i, 7.) * .08 ? 1. : .04;
  vec3 c = out_ && wrong < .9 ? vec3(1., .188, .282) : wild() ? vivid(paint.w + time * (row ? .375 : .208)) : paint.rgb;
  on *= wild() ? 1. : .78 + .16 * sin(time * .9 + i);
  if (info.x > 1.5) {
    on *= row ? .75 : wild() ? .65 : .3;
    p = mix(ends.xy, ends.zw, corner());
  } else {
    vec2 along = ends.zw - ends.xy;
    along /= max(length(along), 1e-4);
    vec2 across = vec2(-along.y, along.x), k = corner() * 2. - 1.;
    p = (k.x < 0. ? ends.xy : ends.zw) + (along * k.x + across * k.y) * REACH;
  }
  segment = ends;
  neighbours = beside;
  tint = vec4(c, on);
  kind = info.xy;
  gl_Position = place(p);
}`,
  frag: `${FRAG}
flat in vec4 segment;
flat in vec4 neighbours;
flat in vec4 tint;
flat in vec2 kind;
in vec2 p;
float toSegment(vec2 a, vec2 b, out float t) {
  vec2 ab = b - a;
  t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-4), 0., 1.);
  return distance(p, a + ab * t);
}
void main() {
  if (kind.x > 1.5) { color = vec4(tint.rgb, 1.) * tint.a; return; }
  float t, u, d = toSegment(segment.xy, segment.zw, t);
  // Where two segments meet, only the nearer one paints, so a corner is no brighter than the
  // line leading into it. The two tests overlap by a hair, or rounding would leave dark specks
  // that neither paints.
  if (neighbours.xy != segment.xy && toSegment(neighbours.xy, segment.xy, u) < d + 1e-3) discard;
  if (neighbours.zw != segment.zw && toSegment(segment.zw, neighbours.zw, u) < d - 2e-3) discard;
  float soft = .5 / pointScale, core;
  if (kind.x > .5) {
    float gap = wide > .5 ? 4. : 3.5;
    float at = kind.y + t * distance(segment.xy, segment.zw);
    float bulb = length(vec2(mod(at, gap) - gap * .5, d));
    core = 1. - smoothstep(.95 - soft, .95 + soft, bulb);
  } else core = 1. - smoothstep(.6 - soft, .6 + soft, d);
  float glow = (.5 * exp(-d * .8) + .1 * exp(-d * .3)) * (1. - smoothstep(5., 8., d));
  color = vec4(tint.rgb * (core + glow), core) * tint.a;
}`,
}

/** City Hall's clock, which runs up to midnight as the ball falls. */
const clock: ShaderSource = {
  vert: `${VERT}
uniform vec3 face;
out vec2 p;
void main() { p = (corner() * 2. - 1.) * 3.; gl_Position = place(face.xy + p * face.z); }`,
  frag: `${FRAG}
uniform vec3 face;
uniform float left; // 1 at the start of the fall, 0 at midnight
in vec2 p;
float hand(float turnBy, float len, float w) {
  vec2 dir = vec2(cos(turnBy), sin(turnBy));
  float t = clamp(dot(p, dir), 0., len);
  float soft = .7 / (face.z * pointScale);
  return 1. - smoothstep(w - soft, w + soft, distance(p, dir * t));
}
void main() {
  float d = length(p), soft = .7 / (face.z * pointScale);
  float on = wrong < .9 ? .25 : 1.;
  float dial = 1. - smoothstep(1. - soft, 1. + soft, d);
  vec3 c = landed() ? vec3(1., .965, .847) : vec3(1., .843, .494);
  float glow = exp(-max(0., d - 1.) * 2.2) * (1. - smoothstep(2., 3., d)) * (landed() ? .9 : .45);
  float minute = -PI / 2. - left * PI * .62, hour = -PI / 2. - left * .16;
  float hands = max(hand(minute, .78, .075), hand(hour, .5, .1));
  c = mix(c, vec3(.165, .063, .188), hands);
  color = vec4(c * dial + vec3(1., .72, .29) * glow * (1. - dial), dial) * on;
}`,
}

/** The pool of light the ball throws on the buildings, and the flecks its crystals scatter. */
const flecks: ShaderSource = {
  vert: `${VERT}
layout(location = 0) in vec4 a; // direction, hue
layout(location = 1) in float grow;
out vec2 q;
out vec2 at;
flat out vec3 tint;
void main() {
  bool dark = wrong < 1.;
  float power = wrong < 1.5 ? .5 : landed() ? 1. : mode == 2. ? .95 : .42 + .4 * charge;
  q = corner() * 2. - 1.;
  vec2 centre = ball, r;
  if (gl_InstanceID == 0) {
    r = vec2(max(size.x * .5, size.y * .62));
    tint = (dark ? vec3(1., .165, .267) : wild() ? vivid(leadHue) : vec3(.553, .42, 1.)) * .55 * power;
  } else {
    float c = cos(spin), s = sin(spin);
    float x = a.x * c + a.z * s, z = a.z * c - a.x * s;
    if (z > -.16 || dark) { gl_Position = AWAY; return; }
    centre += vec2(x, -a.y) / -z * radius * (wide > .5 ? 3.6 : 3.);
    r = vec2(1., .8) * radius * .17 * grow / -z;
    tint = vivid(wild() ? a.w + leadHue : .583 + a.w * .33) * power * min(1., -z * 1.5) * .85;
  }
  at = centre + q * r;
  gl_Position = place(at);
}`,
  frag: `${FRAG}
uniform sampler2D city;
in vec2 q;
in vec2 at;
flat in vec3 tint;
void main() {
  float f = max(0., 1. - length(q));
  if (f <= 0. || at.y > bank) discard;
  color = vec4(tint * f * f * .75 * texture(city, at / size).a, 0.);
}`,
}

/** The pole, the ball's fittings, the lit edge of the roof and the river wall. */
const bars: ShaderSource = {
  vert: `${VERT}
layout(location = 0) in vec4 rect;
layout(location = 1) in vec4 edge;   // colour at the sides, opacity
layout(location = 2) in vec3 middle; // colour down the middle
out float u;
flat out vec4 side;
flat out vec3 mid;
void main() {
  vec2 c = corner();
  u = c.x; side = edge; mid = middle;
  gl_Position = place(rect.xy + c * rect.zw);
}`,
  frag: `${FRAG}
in float u;
flat in vec4 side;
flat in vec3 mid;
void main() { color = vec4(mix(mid, side.rgb, min(1., abs(u - .4) * 1.9)), 1.) * side.a; }`,
}

const facets: ShaderSource = {
  vert: `${VERT}${BALL}
layout(location = 0) in vec3 point;
layout(location = 1) in vec4 face; // its normal, seed
layout(location = 2) in float pick;
flat out vec3 n;
flat out vec3 look; // brightness, hue, pick
out vec3 bary;
out vec2 q;
void main() {
  n = turn(face.xyz);
  if (n.z < .02) { gl_Position = AWAY; return; }
  float l = lit(n, face.w), h;
  if (wrong < 1.1) h = 350. / 360.;
  else if (wild()) h = (n.y * 130. + n.x * 70.) / 360. + time * .528;
  else h = (236. + 52. * sin(n.y * 2.4 + n.x * 1.6 + time * .55 + face.w * .8)) / 360.;
  look = vec3(l, h, pick);
  int i = gl_VertexID % 3;
  bary = vec3(i == 0, i == 1, i == 2);
  vec3 v = turn(point);
  q = vec2(v.x, -v.y);
  gl_Position = place(ball + q * radius);
}`,
  frag: `${FRAG}
flat in vec3 n;
flat in vec3 look;
in vec3 bary;
in vec2 q;
void main() {
  float l = look.x, k = look.z;
  float rim = 1. - n.z, shine = clamp(-n.x * .35 + n.y * .5 + n.z * .5, 0., 1.);
  vec3 soft = fwidth(bary);
  // Each triangle is cut into three, like the real crystals, each catching the light its own way.
  vec3 cut = clamp(.5 + (min(bary.yzx, bary.zxy) - bary) / max(soft, 1e-4), 0., 1.);
  vec3 c = vec3(0.);
  for (int j = 0; j < 3; j++) {
    float i = mod(float(j) + 1., 3.);
    float e = .62 + .3 * mod(i + k, 3.) + .18 * sin(time * 2. + k + i * 2.);
    float b = clamp(.09 + l * (wrong < 1.1 ? .36 : .62) * e + shine * .13 * e + rim * .06, 0., 1.);
    c += cut[j] * hsl(fract(look.y + i * .025), mix(.92, .7, l), b);
  }
  c /= max(cut.x + cut.y + cut.z, 1e-3);
  float edge = min(bary.x, min(bary.y, bary.z)), w = max(soft.x, max(soft.y, soft.z));
  c = mix(c, vec3(1.), smoothstep(.207 - w, .207 + w, edge) * clamp((l - .62) * 1.7, 0., 1.));
  vec3 frame = mix(vec3(.165, .129, .314), vec3(.027, .02, .11), min(1., length(q - vec2(-.3, -.35)) / 1.4));
  c = mix(frame, c, smoothstep(.033 - w, .033 + w, edge));
  float sheen = max(0., 1. - length(q - vec2(-.35, -.45)) / .95);
  color = vec4(mix(c, vec3(1.), .2 * sheen), 1.);
}`,
}

/** The dark sphere behind the facets, which gives the ball a clean round edge. */
const core: ShaderSource = {
  vert: `${VERT}
out vec2 q;
void main() { q = (corner() * 2. - 1.) * 1.02; gl_Position = place(ball + q * radius); }`,
  frag: `${FRAG}
in vec2 q;
void main() {
  float w = 1. / (radius * pointScale);
  float a = 1. - smoothstep(1. - w, 1. + w, length(q));
  color = vec4(mix(vec3(.165, .129, .314), vec3(.027, .02, .11), min(1., length(q - vec2(-.3, -.35)) / 1.4)), 1.) * a;
}`,
}

const glints: ShaderSource = {
  vert: `${VERT}${BALL}
layout(location = 0) in vec4 face; // normal, seed
layout(location = 1) in float pick;
out vec2 q;
flat out float bright;
void main() {
  vec3 n = turn(face.xyz);
  float s = face.w;
  bright = pow(.5 + .5 * sin(time * (1.3 + s * 2.) + pick * 7.), 22.);
  if (n.z < .02 || bright < .2) { gl_Position = AWAY; return; }
  bright *= .4 + lit(n, s);
  if (bright < .3) { gl_Position = AWAY; return; }
  q = corner() * 2. - 1.;
  gl_Position = place(ball + (vec2(n.x, -n.y) + q * .23 * bright) * radius);
}`,
  frag: `${FRAG}
in vec2 q;
flat in float bright;
void main() {
  vec2 a = pow(abs(q), vec2(.36));
  float star = 1. - smoothstep(.8, 1., a.x + a.y), heart = max(0., 1. - length(q) * 4.);
  color = vec4(vec3(star + .7 * heart * heart) * bright, 0.);
}`,
}

const COVER_VERT = `${VERT}
out vec2 uv;
void main() { uv = corner(); gl_Position = vec4(uv * 2. - 1., 0., 1.); }
`

/** Softens the small copy of the ball into its glow. */
const blur: ShaderSource = {
  vert: COVER_VERT,
  frag: `${FRAG}
uniform sampler2D picture;
in vec2 uv;
void main() {
  vec2 px = 1. / vec2(textureSize(picture, 0));
  vec4 c = texture(picture, uv) * .2;
  for (int i = 0; i < 8; i++) {
    float a = float(i) * PI / 4.;
    vec2 d = vec2(cos(a), sin(a)) * px;
    c += texture(picture, uv + d * 2.) * .06 + texture(picture, uv + d * 4.5) * .04;
  }
  color = c;
}`,
}

const bloom: ShaderSource = {
  vert: `${VERT}
out vec2 q;
void main() { q = (corner() * 2. - 1.) * 3.; gl_Position = place(ball + q * radius); }`,
  frag: `${FRAG}
uniform sampler2D near;
uniform sampler2D far;
in vec2 q;
vec3 at(sampler2D t, vec2 uv) {
  return any(greaterThan(abs(uv - .5), vec2(.5))) ? vec3(0.) : texture(t, uv).rgb;
}
void main() {
  float power = landed() ? 1. : mode == 2. ? .75 : .35 + .35 * charge;
  float d = length(q), f = max(0., 1. - max(0., d - .6) / 2.3);
  vec3 c = (wrong < 1.1 ? vec3(1., .157, .314) * .5 : vec3(.51, .373, 1.) * .55) * f * f * power * .8 * smoothstep(.95, 1., d);
  // The small copies cover 1.65 radii either side; the scale spreads each a little wider. y is
  // turned over because they were drawn, not uploaded.
  vec2 s = vec2(q.x, -q.y) / 3.3;
  c += at(near, .5 + s / 1.04) * (.3 + .25 * power);
  vec2 h = .5 / vec2(textureSize(far, 0)), v = .5 + s / 1.24;
  c += (at(far, v + h) + at(far, v - h) + at(far, v + vec2(h.x, -h.y)) + at(far, v + vec2(-h.x, h.y))) * .25 * (.24 + .28 * power) * 1.15;
  color = vec4(c, 0.);
}`,
}

/** The streak of light above the falling ball. */
const trail: ShaderSource = {
  vert: `${VERT}
uniform float reach;
out vec2 q;
void main() {
  q = vec2(corner().x * 2. - 1., corner().y);
  gl_Position = place(ball + vec2(q.x * mix(.2, .95, q.y) * radius, (q.y - 1.) * reach));
}`,
  frag: `${FRAG}
in vec2 q;
void main() { color = vec4(vec3(.667, .51, 1.) * .55 * q.y * (1. - smoothstep(.45, 1., abs(q.x))), 0.); }`,
}

/** The burst of light behind a firework. */
const flash: ShaderSource = {
  vert: `${VERT}
uniform vec4 shell; // x, y, age, reach
out vec2 q;
void main() { q = corner() * 2. - 1.; gl_Position = place(shell.xy + q * shell.w * .8); }`,
  frag: `${FRAG}
uniform vec4 shell;
uniform vec4 kind;
in vec2 q;
void main() {
  float f = max(0., 1. - length(q)), a = max(0., 1. - shell.z / .6);
  color = vec4(vivid(kind.x) * f * f * .62 * a * a, 0.);
}`,
}

// Fireworks. A spark under drag and gravity has an exact position at any moment, so each one
// is a ribbon through where it is now and where it was over the last half second.
export const TRAIL_STEPS = 14
const sparks: ShaderSource = {
  vert: `${VERT}
layout(location = 0) in vec4 r; // four random numbers
uniform vec4 shell; // x, y, age, reach. A negative age is the rocket still climbing
uniform vec4 kind;  // hue, type (0 round, 1 ring, 2 willow, 3 two-tone), sparks in it, turn
out float across;
out vec3 glow;
const float CLIMB = .6;
void main() {
  across = float(gl_VertexID & 1) * 2. - 1.;
  float back = float(gl_VertexID >> 1) / ${(TRAIL_STEPS - 1).toFixed(1)};
  vec2 at, dir;
  float w;
  if (shell.z < 0.) {
    float t = clamp((shell.z + CLIMB - back * .16) / CLIMB, 0., 1.), u = 1. - (1. - t) * (1. - t);
    at = vec2(shell.x + sin(t * 14.) * 1.5, mix(bank - 60., shell.y, u));
    dir = vec2(0., 1.);
    w = 1.4;
    glow = vec3(1., .863, .659) * .75 * (1. - back) * (1. - u * .7);
  } else {
    int i = gl_InstanceID;
    float type = kind.y, turnBy = 2. * PI * float(i) / kind.z + (r.x - .5) * .1 + kind.w;
    bool inner = i % 3 == 0, willow = type == 2.;
    float q = type == 1. ? (inner ? .34 * r.y : .9) : willow ? .25 + .6 * r.y : .18 + .82 * pow(r.y, .55);
    float life = willow ? 1.8 + .9 * r.z : 1. + .75 * r.z, k = willow ? 1.5 : 2., g = size.y * (willow ? .24 : .15);
    float t = max(0., shell.z - back * .5), age = shell.z - t, a = t / life;
    if (a >= 1.) t = life;
    vec2 v = vec2(cos(turnBy), sin(turnBy)) * shell.w * q;
    float e = exp(-k * t), run = (1. - e) / k;
    at = shell.xy + v * run + vec2(0., g / k * (t - run));
    dir = v * e + vec2(0., g / k * (1. - e));
    vec3 c = willow ? vec3(1., .78, .4) : (type == 1. && inner) || (type == 3. && i % 2 == 1) ? vec3(1.) : vivid(kind.x + (r.w < .25 ? .083 : 0.));
    float alive = a >= 1. ? 0. : pow(1. - a, .8) * (a > .55 ? .6 + .4 * sin(t * 40. + r.w * 60.) : 1.);
    glow = (c + vec3(.7) * (1. - smoothstep(0., .12, back))) * alive * exp(-age * 4.6);
    w = 2.1 - min(a, 1.);
  }
  vec2 n = vec2(-dir.y, dir.x) / max(length(dir), 1e-3);
  gl_Position = place(at + n * across * w * .8);
}`,
  frag: `${FRAG}
in float across;
in vec3 glow;
void main() { float f = 1. - across * across; color = vec4(glow * f * 1.25, 0.); }`,
}

/** The river: the city turned over, squashed and rippled. */
const river: ShaderSource = {
  vert: RECT_VERT,
  frag: `${FRAG}
uniform sampler2D mirror;
in vec2 p;
float hash(vec2 q) { return fract(sin(dot(q, vec2(41.3, 289.1))) * 43758.5453); }
void main() {
  float deep = size.y - bank, d = clamp((p.y - bank) / deep, 0., 1.), row = floor((p.y - bank) * .5);
  float sway = (sin(row * .95 + time * 2.4) * 1.7 + sin(row * .41 - time * 1.5) * 2.6) * (.25 + d * 1.7);
  vec2 uv = vec2((p.x + sway) / size.x, d);
  vec3 c = texture(mirror, uv).rgb * .5 + texture(mirror, uv + vec2(0., .012)).rgb * .25 + texture(mirror, uv - vec2(0., .012)).rgb * .25;
  c = mix(vec3(.027, .012, .122), c, .95 - .35 * d);
  c = mix(c, vec3(.031, .012, .149), .12 + .6 * d);
  // Glints: at most one short dash in each cell of a loose grid, blinking on its own clock.
  vec2 cell = vec2(46., 7.), id = floor(p / cell), at = p - id * cell;
  float h = hash(id), on = pow(max(0., sin(time * (1.1 + h * 2.) + h * 50.)), 5.) * step(.55, hash(id + 7.));
  float len = 5. + 11. * hash(id + 3.) * (.5 + d), x = h * (cell.x - len);
  if (at.x > x && at.x < x + len && abs(at.y - 3.) < .5) c += vec3(.85, .8, 1.) * on * .5 * smoothstep(0., .05, d);
  color = vec4(c, 1.);
}`,
}

/** The flash and the shock ring at the moment of landing. */
const burst: ShaderSource = {
  vert: RECT_VERT,
  frag: `${FRAG}
in vec2 p;
void main() {
  float left = max(0., 1. - since / 1.1), w = 3. * left + .5;
  float ring = (1. - smoothstep(w - .5, w + .5, abs(distance(p, ball) - radius - since * size.x * .7))) * .8 * left;
  color = vec4(max(ring, .85 * exp(-since * 5.)));
}`,
}

const snow: ShaderSource = {
  vert: `${VERT}
layout(location = 0) in vec4 r;
flat out vec4 tint;
void main() {
  float fall = bank + 8.;
  vec2 at = vec2(r.x * size.x + sin(time * .8 + r.w * 7.) * 11., mod(r.y * fall + time * (14. + 26. * r.z), fall) - 4.);
  float near = exp(-distance(at, ball) / (radius * 1.9)), a = min(1., .2 + near * 1.5);
  vec3 lamp = wild() ? hsl(leadHue, .95, .86) : vec3(.804, .737, 1.);
  tint = vec4(mix(vec3(.914, .894, 1.), lamp, smoothstep(.1, .3, near)), a);
  gl_PointSize = 2. * ((.6 + 1.3 * fract(r.w * 13.7)) * (1. + near * .5) * pointScale + .5);
  gl_Position = place(at);
}`,
  frag: `${FRAG}
flat in vec4 tint;
void main() {
  float d = length(gl_PointCoord - .5) * 2.;
  color = vec4(tint.rgb, 1.) * tint.a * (1. - smoothstep(.55, 1., d));
}`,
}

const confetti: ShaderSource = {
  vert: `${VERT}
layout(location = 0) in vec4 a;
layout(location = 1) in vec4 b;
flat out vec4 tint;
void main() {
  bool thrown = gl_InstanceID % 20 < 11;
  float t = since, h = size.y;
  vec2 from, v;
  if (thrown) {
    float turnBy = -PI * a.x, speed = (.25 + .9 * a.y) * h * 1.05;
    from = land;
    v = vec2(cos(turnBy) * (wide > .5 ? 1.1 : .55), sin(turnBy)) * speed;
  } else {
    from = vec2(a.x * size.x, -a.y * h * .6 - 10.);
    v = vec2((a.z - .5) * 40., 40. + 80. * a.w);
  }
  float flutter = 4. + 7. * b.x, drop = h * .3;
  vec2 at = from + vec2(v.x / 1.5 * (1. - exp(-1.5 * t)) + 6. * sin(t * flutter * .7 + b.y * 6.), (v.y - drop) / 1.1 * (1. - exp(-1.1 * t)) + drop * t);
  if (at.y > h + 20.) { gl_Position = AWAY; return; }
  float spinBy = b.z * 6. + (b.w - .5) * 12. * t, face = cos(b.y * 6. + flutter * t);
  vec2 k = (corner() - .5) * vec2(5. + 5. * a.z, (3. + 4. * a.w) * face);
  at += mat2(cos(spinBy), sin(spinBy), -sin(spinBy), cos(spinBy)) * k;
  float pick = floor(fract(b.w * 31.7) * 6.);
  vec3 c = pick < 1. ? vec3(1.) : pick < 2. ? vec3(.788, .722, 1.) : pick < 3. ? vec3(.541, .42, 1.) : pick < 4. ? vec3(1., .416, .757) : pick < 5. ? vec3(.435, .839, 1.) : vec3(1., .886, .541);
  c = mix(c, vec3(1.), .8 * step(.86, face));
  tint = vec4(c, 1.) * (.55 + .45 * abs(face));
  gl_Position = place(at);
}`,
  frag: `${FRAG}
flat in vec4 tint;
void main() { color = tint; }`,
}

export const SHADERS = {
  sky,
  image,
  points,
  windows,
  pieces,
  clock,
  flecks,
  bars,
  facets,
  core,
  glints,
  blur,
  bloom,
  trail,
  flash,
  sparks,
  river,
  burst,
  snow,
  confetti,
}

export type ShaderName = keyof typeof SHADERS
