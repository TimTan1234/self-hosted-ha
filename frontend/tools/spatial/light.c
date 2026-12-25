// Light arriving at every sample point, one value per lamp. Direct light first, then light gathered from what
// each ray hits. Sixteen neighbouring points share one large ray pattern between them; averaging the gathered
// part over those sixteen removes the sampling error without touching the sharp direct shadows. cc -O3
// -march=native -ffast-math -fopenmp light.c -o light -lm ; light job.bin out.bin
#include <immintrin.h>
#include <math.h>
#include <omp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#define EPS .0004f
#define THROUGH .35f // share of light a thin sheet (cloth, leaf) shows from its other side
#define MAXL 24
typedef struct {
  __m256 lo[3], hi[3];
  int kid[8];
} Node; // kid >= 0: node, < 0: triangle packet -kid-1, INT_MIN: empty
typedef struct {
  __m256 a[3], u[3], v[3];
  __m256i flag;
  int id[8];
} Pack;
typedef struct {
  float o[3], u[3], v[3], step;
  int nu, nv, p0, hid;
} Plane; // hid: removed wall or ceiling, still reflects lamp light, open for the ambient layer
typedef struct {
  int layer, skip, sky, sun, n;
  float near, max, power, win[5];
  float *s;
} Lamp;
typedef struct {
  float lo[3], hi[3];
  int l, r, first, n;
} B2;
static int nt, np, npl, nln, nl, L, nrun, run[8], nn, npk, nb;
static float *V, *alb, *P, *R, *E, *D, *G;
static int *flag, *sheet, *C, *two, *lnk, *phase;
static unsigned char *bad;
static Plane *pl;
static Lamp *lamp;
static Node *N;
static Pack *K;
static B2 *b2;
static int *ord;
static float *cen;
static float area(const float *lo, const float *hi) {
  float x = hi[0] - lo[0], y = hi[1] - lo[1], z = hi[2] - lo[2];
  return x < 0 ? 0 : x * y + y * z + z * x;
}
static void none(float *lo, float *hi) {
  for (int k = 0; k < 3; k++) {
    lo[k] = 1e9f;
    hi[k] = -1e9f;
  }
}
static void grow(float *lo, float *hi, int t) {
  for (int c = 0; c < 3; c++)
    for (int k = 0; k < 3; k++) {
      float x = V[9 * t + 3 * c + k];
      if (x < lo[k])
        lo[k] = x;
      if (x > hi[k])
        hi[k] = x;
    }
}
static int make(int first, int n) {
  int id = nb++;
  float lo[3], hi[3], cl[3], ch[3];
  none(lo, hi);
  none(cl, ch);
  for (int i = first; i < first + n; i++) {
    grow(lo, hi, ord[i]);
    for (int k = 0; k < 3; k++) {
      float x = cen[3 * ord[i] + k];
      cl[k] = fminf(cl[k], x);
      ch[k] = fmaxf(ch[k], x);
    }
  }
  memcpy(b2[id].lo, lo, 12);
  memcpy(b2[id].hi, hi, 12);
  b2[id].first = first;
  b2[id].n = n;
  b2[id].l = -1;
  if (n <= 4)
    return id;
  enum { Q = 16 };
  float best = 1e30f, at = 0;
  int ax = -1;
  for (int k = 0; k < 3; k++) {
    float w = ch[k] - cl[k];
    if (w < 1e-7f)
      continue;
    int cnt[Q] = {0};
    float bl[Q][3], bh[Q][3];
    for (int q = 0; q < Q; q++)
      none(bl[q], bh[q]);
    for (int i = first; i < first + n; i++) {
      int q = (int)((cen[3 * ord[i] + k] - cl[k]) / w * Q);
      if (q > Q - 1)
        q = Q - 1;
      cnt[q]++;
      grow(bl[q], bh[q], ord[i]);
    }
    float ra[Q], l[3], h[3];
    int rc[Q], m = 0;
    none(l, h);
    for (int q = Q - 1; q > 0; q--) {
      for (int j = 0; j < 3; j++) {
        l[j] = fminf(l[j], bl[q][j]);
        h[j] = fmaxf(h[j], bh[q][j]);
      }
      m += cnt[q];
      ra[q] = area(l, h);
      rc[q] = m;
    }
    none(l, h);
    m = 0;
    for (int q = 0; q < Q - 1; q++) {
      for (int j = 0; j < 3; j++) {
        l[j] = fminf(l[j], bl[q][j]);
        h[j] = fmaxf(h[j], bh[q][j]);
      }
      m += cnt[q];
      if (!m || !rc[q + 1])
        continue;
      float c = area(l, h) * m + ra[q + 1] * rc[q + 1];
      if (c < best) {
        best = c;
        ax = k;
        at = cl[k] + (q + 1) * w / Q;
      }
    }
  }
  int m = first;
  if (ax >= 0)
    for (int i = first; i < first + n; i++)
      if (cen[3 * ord[i] + ax] < at) {
        int t = ord[i];
        ord[i] = ord[m];
        ord[m++] = t;
      }
  if (m == first || m == first + n)
    m = first + n / 2;
  int l = make(first, m - first), r = make(m, first + n - m);
  b2[id].l = l;
  b2[id].r = r;
  return id;
}
static int pack(int id) {
  B2 *b = &b2[id];
  Pack *k = &K[npk];
  memset(k, 0, sizeof *k);
  int *f = (int *)&k->flag;
  for (int i = 0; i < 8; i++) {
    f[i] = -1;
    k->id[i] = -1;
  }
  for (int i = 0; i < b->n; i++) {
    int t = ord[b->first + i];
    k->id[i] = t;
    f[i] = flag[t];
    for (int j = 0; j < 3; j++) {
      ((float *)&k->a[j])[i] = V[9 * t + j];
      ((float *)&k->u[j])[i] = V[9 * t + 3 + j] - V[9 * t + j];
      ((float *)&k->v[j])[i] = V[9 * t + 6 + j] - V[9 * t + j];
    }
  }
  return -(npk++) - 1;
}
static int wide(int id) {
  int kid[8], n = 0;
  if (b2[id].l < 0)
    kid[n++] = id;
  else {
    kid[n++] = b2[id].l;
    kid[n++] = b2[id].r;
  }
  while (n < 8) {
    int w = -1;
    float a = -1;
    for (int i = 0; i < n; i++)
      if (b2[kid[i]].l >= 0) {
        float q = area(b2[kid[i]].lo, b2[kid[i]].hi);
        if (q > a) {
          a = q;
          w = i;
        }
      }
    if (w < 0)
      break;
    int o = kid[w];
    kid[w] = b2[o].l;
    kid[n++] = b2[o].r;
  }
  int me = nn++;
  for (int i = 0; i < 8; i++) {
    for (int k = 0; k < 3; k++) {
      ((float *)&N[me].lo[k])[i] = i < n ? b2[kid[i]].lo[k] : 1e9f;
      ((float *)&N[me].hi[k])[i] = i < n ? b2[kid[i]].hi[k] : -1e9f;
    }
    N[me].kid[i] = 0x80000000;
  }
  for (int i = 0; i < n; i++) {
    int r = b2[kid[i]].l < 0 ? pack(kid[i]) : wide(kid[i]);
    N[me].kid[i] = r;
  }
  return me;
}
typedef struct {
  float t, u, v;
  int id;
} Hit;
static int trace(const float *o, const float *d, float tmax, int skip, int any, Hit *h) {
  float iv[3];
  int neg[3];
  __m256 O[3], I[3], Dv[3];
  for (int k = 0; k < 3; k++) {
    iv[k] = 1.f / (fabsf(d[k]) < 1e-9f ? 1e-9f : d[k]);
    neg[k] = iv[k] < 0;
    O[k] = _mm256_set1_ps(o[k]);
    I[k] = _mm256_set1_ps(iv[k]);
    Dv[k] = _mm256_set1_ps(d[k]);
  }
  int st[128], sp = 1;
  float sd[128];
  st[0] = 0;
  sd[0] = 0;
  const __m256 zero = _mm256_setzero_ps(), one = _mm256_set1_ps(1);
  const __m256i sk = _mm256_set1_epi32(skip);
  h->id = -1;
  while (sp) {
    sp--;
    if (sd[sp] >= tmax)
      continue;
    int ref = st[sp];
    if (ref >= 0) {
      const Node *n = &N[ref];
      __m256 a = zero, b = _mm256_set1_ps(tmax);
      for (int k = 0; k < 3; k++) {
        __m256 x = _mm256_mul_ps(_mm256_sub_ps(neg[k] ? n->hi[k] : n->lo[k], O[k]), I[k]),
               y = _mm256_mul_ps(_mm256_sub_ps(neg[k] ? n->lo[k] : n->hi[k], O[k]), I[k]);
        a = _mm256_max_ps(a, x);
        b = _mm256_min_ps(b, y);
      }
      int m = _mm256_movemask_ps(_mm256_cmp_ps(a, b, _CMP_LE_OQ));
      float ta[8];
      _mm256_storeu_ps(ta, a);
      int from = sp;
      while (m) {
        int i = __builtin_ctz(m);
        m &= m - 1;
        if (n->kid[i] == (int)0x80000000)
          continue;
        int j = sp++;
        while (j > from && sd[j - 1] < ta[i]) {
          sd[j] = sd[j - 1];
          st[j] = st[j - 1];
          j--;
        }
        sd[j] = ta[i];
        st[j] = n->kid[i];
      }
      continue;
    }
    const Pack *k = &K[-ref - 1];
#define X(a, b, i, j) _mm256_fmsub_ps(a[i], b[j], _mm256_mul_ps(a[j], b[i]))
#define DOT(a, b) _mm256_fmadd_ps(a[0], b[0], _mm256_fmadd_ps(a[1], b[1], _mm256_mul_ps(a[2], b[2])))
    __m256 p[3] = {X(Dv, k->v, 1, 2), X(Dv, k->v, 2, 0), X(Dv, k->v, 0, 1)}, det = DOT(k->u, p),
           inv = _mm256_div_ps(one, det),
           s[3] = {_mm256_sub_ps(O[0], k->a[0]), _mm256_sub_ps(O[1], k->a[1]), _mm256_sub_ps(O[2], k->a[2])},
           u = _mm256_mul_ps(DOT(s, p), inv), q[3] = {X(s, k->u, 1, 2), X(s, k->u, 2, 0), X(s, k->u, 0, 1)},
           v = _mm256_mul_ps(DOT(Dv, q), inv), t = _mm256_mul_ps(DOT(k->v, q), inv);
    __m256 ok =
        _mm256_and_ps(_mm256_and_ps(_mm256_cmp_ps(u, zero, _CMP_GE_OQ), _mm256_cmp_ps(v, zero, _CMP_GE_OQ)),
                      _mm256_and_ps(_mm256_cmp_ps(_mm256_add_ps(u, v), one, _CMP_LE_OQ),
                                    _mm256_and_ps(_mm256_cmp_ps(t, _mm256_set1_ps(1e-5f), _CMP_GT_OQ),
                                                  _mm256_cmp_ps(t, _mm256_set1_ps(tmax), _CMP_LT_OQ))));
    ok = _mm256_and_ps(ok, _mm256_cmp_ps(_mm256_mul_ps(det, det), _mm256_set1_ps(1e-26f), _CMP_GT_OQ));
    ok = _mm256_and_ps(ok, _mm256_castsi256_ps(_mm256_and_si256(
                               _mm256_cmpeq_epi32(_mm256_and_si256(k->flag, sk), _mm256_setzero_si256()),
                               _mm256_cmpgt_epi32(k->flag, _mm256_set1_epi32(-1)))));
    int m = _mm256_movemask_ps(ok);
    if (!m)
      continue;
    if (any)
      return 1;
    float T[8], U[8], W[8];
    _mm256_storeu_ps(T, t);
    _mm256_storeu_ps(U, u);
    _mm256_storeu_ps(W, v);
    while (m) {
      int i = __builtin_ctz(m);
      m &= m - 1;
      if (T[i] < tmax) {
        tmax = T[i];
        h->t = tmax;
        h->u = U[i];
        h->v = W[i];
        h->id = k->id[i];
      }
    }
  }
  return h->id >= 0;
}
static const float SUB[8] = {-.5f, -.5f, .5f, .5f, .5f, -.5f, -.5f, .5f};
typedef struct {
  float n[3], a[3], b[3], o[3], r;
} Site;
static Site site(int i, float sg) {
  Site s;
  for (int k = 0; k < 3; k++) {
    s.n[k] = P[6 * i + 3 + k] * sg;
    s.o[k] = P[6 * i + k] + s.n[k] * (sg < 0 ? EPS + .003f : EPS);
  }
  float *n = s.n, g = n[2] >= 0 ? 1.f : -1.f, a = -1.f / (g + n[2]), b = n[0] * n[1] * a;
  s.a[0] = 1 + g * n[0] * n[0] * a;
  s.a[1] = g * b;
  s.a[2] = -g * n[0];
  s.b[0] = b;
  s.b[1] = g + n[1] * n[1] * a;
  s.b[2] = -n[1];
  s.r = R[i];
  return s;
}
static inline void shift(const Site *s, int k, float *o) {
  float u = SUB[2 * (k & 3)] * s->r, v = SUB[2 * (k & 3) + 1] * s->r;
  for (int j = 0; j < 3; j++)
    o[j] = s->o[j] + s->a[j] * u + s->b[j] * v;
}
static void direct(int i, float sg, float part) {
  Site s = site(i, sg);
  Hit h;
  for (int q = 0; q < nl; q++) {
    Lamp *l = &lamp[q];
    float e = 0;
    for (int k = 0; k < l->n; k++) {
      float o[3];
      shift(&s, k, o);
      if (l->sun) {
        float *d = l->s + 3 * k, c = s.n[0] * d[0] + s.n[1] * d[1] + s.n[2] * d[2];
        if (c <= 0)
          continue;
        float t = (l->win[0] - o[0]) / d[0], y = o[1] + d[1] * t, z = o[2] + d[2] * t;
        if (t <= 0 || y < l->win[1] || y > l->win[2] || z < l->win[3] || z > l->win[4])
          continue;
        if (!trace(o, d, 1e9f, l->skip, 1, &h))
          e += c * l->power / l->n;
        continue;
      }
      float *S = l->s + 7 * k, d[3] = {S[0] - o[0], S[1] - o[1], S[2] - o[2]},
            c = s.n[0] * d[0] + s.n[1] * d[1] + s.n[2] * d[2];
      if (c <= 0)
        continue;
      float f = -(S[3] * d[0] + S[4] * d[1] + S[5] * d[2]);
      if (f <= 0)
        continue;
      float d2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2], m = sqrtf(d2);
      for (int j = 0; j < 3; j++)
        d[j] /= m;
      if (trace(o, d, m - .002f, l->skip, 1, &h))
        continue;
      e += c * f / (d2 * fmaxf(d2, l->near)) * S[6] * (l->sky ? .55f + .45f * fmaxf(0, d[1]) : 1);
    }
    D[(size_t)i * L + l->layer] += fminf(e, l->max) * part;
  }
}
static float gather(int i, float sg, float part, const float *dir, int M) {
  Site s = site(i, sg);
  float sum[MAXL] = {0};
  int buried = 0;
  Hit h;
  for (int k = 0; k < M; k++) {
    float o[3], d[3];
    shift(&s, k, o);
    const float *c = dir + 3 * k;
    for (int j = 0; j < 3; j++)
      d[j] = c[0] * s.a[j] + c[1] * s.b[j] + c[2] * s.n[j];
    if (!trace(o, d, 1e9f, 0, 0, &h)) {
      sum[0] += d[1] > 0 ? .45f + .55f * d[1] : .1f;
      continue;
    }
    int t = h.id;
    float *q = V + 9 * t, u[3], v[3];
    for (int j = 0; j < 3; j++) {
      u[j] = q[3 + j] - q[j];
      v[j] = q[6 + j] - q[j];
    }
    float back = (u[1] * v[2] - u[2] * v[1]) * d[0] + (u[2] * v[0] - u[0] * v[2]) * d[1] +
                 (u[0] * v[1] - u[1] * v[0]) * d[2];
    if (back > 0 && !sheet[t]) {
      if (h.t < .12f)
        buried++;
      continue;
    }
    int c0 = C[3 * t];
    float g = alb[t];
    if (c0 < 0) {
      if (c0 == -1)
        continue;
      Plane *p = &pl[-2 - c0];
      float x = 0, y = 0;
      for (int j = 0; j < 3; j++) {
        float w = o[j] + d[j] * h.t - p->o[j];
        x += w * p->u[j];
        y += w * p->v[j];
      }
      int iu = (int)(x / p->step), iv = (int)(y / p->step);
      iu = iu < 0 ? 0 : iu >= p->nu ? p->nu - 1 : iu;
      iv = iv < 0 ? 0 : iv >= p->nv ? p->nv - 1 : iv;
      float *e = E + (size_t)(p->p0 + iv * p->nu + iu) * L;
      if (p->hid)
        sum[0] += d[1] > 0 ? .45f + .55f * d[1] : .1f;
      else
        sum[0] += g * e[0];
      for (int m = 1; m < L; m++)
        sum[m] += g * e[m];
      continue;
    }
    float *e0 = E + (size_t)c0 * L, *e1 = E + (size_t)C[3 * t + 1] * L, *e2 = E + (size_t)C[3 * t + 2] * L,
          w1 = h.u * g, w2 = h.v * g, w0 = g - w1 - w2;
    for (int m = 0; m < L; m++)
      sum[m] += w0 * e0[m] + w1 * e1[m] + w2 * e2[m];
  }
  for (int m = 0; m < L; m++)
    G[(size_t)i * L + m] += sum[m] / M * part;
  return (float)buried / M;
}
// Points hidden inside other objects take the light of their visible neighbours, or edges would show dark
// lines.
static void fill(void) {
  unsigned char *todo = malloc(np);
  memcpy(todo, bad, np);
  int *n = malloc(4ul * np);
  float *add = malloc(4ul * np * L);
  for (int it = 0; it < 24; it++) {
    memset(n, 0, 4ul * np);
    int left = 0;
    for (int k = 0; k < 2 * nln; k++) {
      int a = lnk[k], b = lnk[k ^ 1];
      if (!todo[a] || todo[b])
        continue;
      if (!n[a]++)
        memset(add + (size_t)a * L, 0, 4 * L);
      for (int m = 0; m < L; m++)
        add[(size_t)a * L + m] += E[(size_t)b * L + m];
    }
    for (int i = 0; i < np; i++)
      if (todo[i] && n[i]) {
        for (int m = 0; m < L; m++)
          E[(size_t)i * L + m] = add[(size_t)i * L + m] / n[i];
        todo[i] = 0;
        left++;
      }
    if (!left)
      break;
  }
  free(todo);
  free(n);
  free(add);
}
// Average the gathered light over one 4 x 4 cell (flat surfaces) or over the connected corners of the same
// smooth face.
static void smooth(void) {
  int nv = npl ? pl[0].p0 : np;
  float *t = malloc(4ul * np * L), *w = malloc(4ul * np);
  for (int it = 0; it < 3; it++) {
    for (int i = 0; i < nv; i++) {
      w[i] = bad[i] ? 0 : 1;
      for (int m = 0; m < L; m++)
        t[(size_t)i * L + m] = G[(size_t)i * L + m] * w[i];
    }
    for (int k = 0; k < 2 * nln; k++) {
      int a = lnk[k], b = lnk[k ^ 1];
      if (a >= nv || b >= nv || bad[b])
        continue;
      float c = P[6 * a + 3] * P[6 * b + 3] + P[6 * a + 4] * P[6 * b + 4] + P[6 * a + 5] * P[6 * b + 5];
      if (c < .7f)
        continue;
      c = c * c * c * c * .5f;
      w[a] += c;
      for (int m = 0; m < L; m++)
        t[(size_t)a * L + m] += G[(size_t)b * L + m] * c;
    }
    for (int i = 0; i < nv; i++)
      if (w[i] > 0)
        for (int m = 0; m < L; m++)
          G[(size_t)i * L + m] = t[(size_t)i * L + m] / w[i];
  }
  static const float K5[5] = {.5f, 1, 1, 1, .5f};
  for (int q = 0; q < npl; q++) {
    Plane *p = &pl[q];
    for (int ax = 0; ax < 2; ax++) {
      int st = ax ? p->nu : 1, len = ax ? p->nv : p->nu;
      for (int i = p->p0; i < p->p0 + p->nu * p->nv; i++) {
        int at = ax ? (i - p->p0) / p->nu : (i - p->p0) % p->nu;
        float s = 0;
        memset(t + (size_t)i * L, 0, 4 * L);
        for (int d = -2; d <= 2; d++) {
          if (at + d < 0 || at + d >= len || bad[i + d * st])
            continue;
          s += K5[d + 2];
          for (int m = 0; m < L; m++)
            t[(size_t)i * L + m] += K5[d + 2] * G[(size_t)(i + d * st) * L + m];
        }
        if (s > 0)
          for (int m = 0; m < L; m++)
            t[(size_t)i * L + m] /= s;
        else
          memcpy(t + (size_t)i * L, G + (size_t)i * L, 4 * L);
      }
      memcpy(G + (size_t)p->p0 * L, t + (size_t)p->p0 * L, 4ul * p->nu * p->nv * L);
    }
  }
  free(t);
  free(w);
}
static void *rd(FILE *f, size_t n) {
  void *p = malloc(n * 4 + 4);
  if (fread(p, 4, n, f) != n) {
    fprintf(stderr, "short input\n");
    exit(1);
  }
  return p;
}
int main(int argc, char **argv) {
  FILE *f = fopen(argv[1], "rb");
  if (!f)
    return 1;
  int *h = rd(f, 16);
  nt = h[0];
  np = h[1];
  npl = h[2];
  nln = h[3];
  nl = h[4];
  L = h[5];
  nrun = h[6];
  memcpy(run, h + 8, 4 * nrun);
  if (L > MAXL)
    return 1;
  V = rd(f, 9ul * nt);
  alb = rd(f, nt);
  flag = rd(f, nt);
  sheet = rd(f, nt);
  C = rd(f, 3ul * nt);
  P = rd(f, 6ul * np);
  R = rd(f, np);
  two = rd(f, np);
  phase = rd(f, np);
  pl = rd(f, 14ul * npl);
  lnk = rd(f, 2ul * nln);
  lamp = calloc(nl, sizeof(Lamp));
  for (int i = 0; i < nl; i++) {
    int *q = rd(f, 13);
    memcpy(&lamp[i], q, 52);
    lamp[i].s = rd(f, (size_t)lamp[i].n * (lamp[i].sun ? 3 : 7));
  }
  fclose(f);
  double t0 = omp_get_wtime();
  ord = malloc(4ul * nt);
  cen = malloc(12ul * nt);
  b2 = malloc(sizeof(B2) * 2 * nt);
  for (int i = 0; i < nt; i++) {
    ord[i] = i;
    for (int k = 0; k < 3; k++)
      cen[3 * i + k] = (V[9 * i + k] + V[9 * i + 3 + k] + V[9 * i + 6 + k]) / 3;
  }
  int root = make(0, nt);
  N = aligned_alloc(32, sizeof(Node) * nb);
  K = aligned_alloc(32, sizeof(Pack) * nb);
  wide(root);
  printf("tree %.1f s\n", omp_get_wtime() - t0);
  E = calloc((size_t)np * L, 4);
  D = calloc((size_t)np * L, 4);
  G = calloc((size_t)np * L, 4);
  bad = calloc(np, 1);
  t0 = omp_get_wtime();
#pragma omp parallel for schedule(dynamic, 256)
  for (int i = 0; i < np; i++) {
    direct(i, 1, two[i] ? 1 - THROUGH : 1);
    if (two[i])
      direct(i, -1, THROUGH);
  }
  memcpy(E, D, 4ul * np * L);
  printf("direct %.1f s\n", omp_get_wtime() - t0);
  fflush(stdout);
  for (int r = 0; r < nrun; r++) {
    int M = run[r];
    t0 = omp_get_wtime();
    float *dir = malloc(12ul * M * 16);
    for (int j = 0; j < 16 * M; j++) {
      float u = (j + .5f) / (16 * M), q = sqrtf(u), a = 6.28318531f * (float)fmod(j * .6180339887, 1),
            *w = dir + 3 * ((j & 15) * M + (j >> 4));
      w[0] = q * cosf(a);
      w[1] = q * sinf(a);
      w[2] = sqrtf(1 - u);
    }
    memset(G, 0, 4ul * np * L);
#pragma omp parallel for schedule(dynamic, 256)
    for (int i = 0; i < np; i++) {
      const float *w = dir + 3 * phase[i] * M;
      float q = gather(i, 1, two[i] ? 1 - THROUGH : 1, w, M);
      if (two[i])
        gather(i, -1, THROUGH, w, M);
      bad[i] = !two[i] && q > .3f;
    }
    smooth();
    for (size_t i = 0; i < (size_t)np * L; i++)
      E[i] = D[i] + G[i];
    fill();
    free(dir);
    printf("gather %d: %.1f s\n", M, omp_get_wtime() - t0);
    fflush(stdout);
  }
  f = fopen(argv[2], "wb");
  fwrite(E, 4, (size_t)np * L, f);
  fwrite(bad, 1, np, f);
  fclose(f);
  return 0;
}
