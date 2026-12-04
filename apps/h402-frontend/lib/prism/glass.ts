const color = `
  vec3 fromSrgb(vec3 c) {
    return mix(c / 12.92, pow((c + .055) / 1.055, vec3(2.4)), step(vec3(.04045), c));
  }
  vec3 toSrgb(vec3 c) {
    c = max(c, 0.);
    return mix(c * 12.92, 1.055 * pow(c, vec3(1. / 2.4)) - .055, step(vec3(.0031308), c));
  }
`;

export const screenVertex = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0., 1.);
  }
`;

export const backgroundFragment = `
  uniform sampler2D uLight;
  varying vec2 vUv;
  ${color}
  void main() {
    vec4 light = texture2D(uLight, vUv);
    vec3 bg = vec3(21., 21., 23.) / 255.;
    gl_FragColor = vec4(fromSrgb(1. - (1. - bg) * (1. - light.rgb * light.a)), 1.);
  }
`;

export const displayFragment = `
  uniform sampler2D uTarget;
  varying vec2 vUv;
  ${color}
  void main() { gl_FragColor = vec4(toSrgb(texture2D(uTarget, vUv).rgb), 1.); }
`;

export const glassVertex = `
  varying vec3 vPoint;
  varying vec3 vNormal;
  void main() {
    vPoint = (modelMatrix * vec4(position, 1.)).xyz;
    vNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * vec4(vPoint, 1.);
  }
`;

// For a source in the room, project the ray onto the face of its softbox.
const studio = `
  float panel(vec3 ray, vec3 axis, vec2 size, float feather) {
    float facing = dot(ray, axis);
    if (facing <= 0.) return 0.;
    vec3 right = normalize(cross(vec3(0., 1., 0.), axis));
    vec3 up = cross(axis, right);
    vec2 projected = abs(vec2(dot(ray, right), dot(ray, up)) / facing);
    vec2 mask = 1. - smoothstep(size * .5, size * .5 + feather, projected);
    return mask.x * mask.y;
  }

  vec3 environment(vec3 ray) {
    float surface = smoothstep(-.9, .7, ray.z);
    vec3 value = mix(vec3(.005, .005, .007), vec3(.018, .019, .024), surface);
    value += vec3(.017, .015, .015) * smoothstep(.02, .95, -ray.y);
    value += vec3(.82, .84, .88) * .011 * panel(ray, normalize(vec3(-.82, .08, .57)), vec2(1.35, 1.1), .22);
    value += vec3(1., .97, .91) * .22 * panel(ray, normalize(vec3(0., -.707, .707)), vec2(.38, .62), .18);
    value += vec3(.76, .88, 1.) * 20. * panel(ray, normalize(vec3(.612, .354, .707)), vec2(.5, .16), .035);
    return 2.3 * fromSrgb(pow(value / (1. + value), vec3(1. / 2.2)));
  }
`;

const optics = `
  uniform vec4 uPlanes[5];
  uniform float uSide;
  const float ior = 1.645;
  const float f0 = (ior - 1.) * (ior - 1.) / ((ior + 1.) * (ior + 1.));
  const float reflection = 2.14;
  float fresnel(float cosine) {
    return f0 + (1. - f0) * pow(1. - clamp(cosine, 0., 1.), 5.);
  }
  float intersectBox(vec3 p, vec3 d, int skip, out int face) {
    float nearest = 1.e6;
    face = -1;
    for (int i = 0; i < 5; i++) {
      if (i == skip) continue;
      vec4 plane = uPlanes[i];
      float direction = dot(plane.xyz, d);
      if (direction <= .0001) continue;
      float t = (plane.w * uSide - dot(plane.xyz, p)) / direction;
      if (t > .0002 && t < nearest) {
        nearest = t;
        face = i;
      }
    }
    return nearest;
  }
`;

export const backFragment = `
  varying vec3 vPoint;
  varying vec3 vNormal;
  ${color}
  ${studio}
  ${optics}

  vec3 trace(vec3 origin, vec3 direction, vec3 normal, out float exitWeight) {
    int skip = -1;
    for (int bounce = 0; bounce < 3; bounce++) {
      vec3 outside = refract(direction, normal, ior);
      if (dot(outside, outside) > .00001) {
        exitWeight = 1. - fresnel(dot(-direction, normal));
        return outside;
      }
      direction = reflect(direction, normal);
      int face;
      float distance = intersectBox(origin, direction, skip, face);
      if (face < 0) break;
      origin += direction * distance;
      normal = -uPlanes[face].xyz;
      skip = face;
    }
    exitWeight = 0.;
    return direction;
  }

  void main() {
    vec3 incident = normalize(vPoint - cameraPosition);
    vec3 inward = -normalize(vNormal);
    float facing = max(0., dot(-incident, inward));
    float firstExit;
    vec3 escaped = trace(vPoint, incident, inward, firstExit);
    vec3 bounce = reflect(incident, inward);
    int face;
    float distance = intersectBox(vPoint, bounce, -1, face);
    float exitWeight = 0.;
    vec3 outDir = bounce;
    if (face >= 0) outDir = trace(vPoint + bounce * distance, bounce, -uPlanes[face].xyz, exitWeight);
    float weight = firstExit > 0. ? fresnel(facing) : 1.;
    vec3 reflected = environment(outDir) * exitWeight + environment(escaped) * .16;
    gl_FragColor = vec4(reflected * reflection * weight, weight);
  }
`;

export const frontFragment = `
  uniform sampler2D uTarget;
  uniform mat4 uViewProj;
  varying vec3 vPoint;
  varying vec3 vNormal;
  ${color}
  ${studio}
  ${optics}
  void main() {
    vec3 n = normalize(vNormal);
    vec3 incident = normalize(vPoint - cameraPosition);
    float facing = max(0., dot(-incident, n));
    float f = fresnel(facing);
    vec3 inGlass = refract(incident, n, 1. / ior);
    int face;
    float distance = intersectBox(vPoint, inGlass, -1, face);
    if (face < 0) distance = 0.;
    vec4 clip = uViewProj * vec4(vPoint + distance * inGlass, 1.);
    vec2 look = clamp(.5 * clip.xy / clip.w + .5, 0., 1.);
    vec3 transmission = texture2D(uTarget, look).rgb;
    transmission *= exp(-vec3(1., 1., .54) * distance * .57 / uSide);
    vec3 env = environment(reflect(incident, n));
    float luminance = dot(env, vec3(.2126, .7152, .0722));
    float highlight = smoothstep(.5, .82, luminance) * min(reflection * .4, .7)
      * (.65 + .35 * pow(1. - facing, 1.5));
    vec3 value = transmission * (1. - f) + env * (reflection * f + highlight);
    vec3 shoulder = max(value - .8, 0.);
    value = min(value, .8) + shoulder / (1. + 5. * shoulder);
    gl_FragColor = vec4(toSrgb(value), 1.);
  }
`;
