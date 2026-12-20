// OpenAPI 3.1 description of the read-only /v1 API, served at
// GET /v1/openapi.json so the agent on the other end can wire itself up.
// /v1/sync is the app's private write path and is deliberately left out.

const error = { $ref: '#/components/responses/Error' };

const commonErrors = {
  '401': { ...error, description: 'Missing or wrong X-API-Key (code: unauthorized).' },
  '429': { ...error, description: 'Rate limited (code: rate_limited).' },
  '503': { ...error, description: 'Server not configured (code: not_configured).' },
};

const dataErrors = {
  ...commonErrors,
  '404': { ...error, description: 'Nothing synced from the app yet (code: no_data).' },
};

const dateParam = (name: string, description: string) => ({
  name,
  in: 'query',
  required: false,
  description,
  schema: { type: 'string', format: 'date', example: '2026-12-14' },
});

export const buildOpenApiDocument = (origin: string) => ({
  openapi: '3.1.0',
  info: {
    title: 'IronLog training log API',
    version: '1.0.0',
    description: [
      "Read-only access to one lifter's strength-training log and body metrics, for an AI coach.",
      '',
      'Recommended flow for a weekly review:',
      '1. GET /v1/coach/focus — what to analyze and how to read the numbers.',
      '2. GET /v1/coach/data — the last 8 calendar weeks, aggregated per week.',
      '3. GET /v1/workouts — individual entries, if more detail is needed.',
      '',
      'All dates are calendar dates (YYYY-MM-DD) in the lifter\'s time zone. Weeks run Monday to Sunday.',
      'All loads are effective kilograms. Data is pushed by the app on every save; `syncedAt` says when.',
      'Errors return an HTTP status code and a JSON body {"error": string, "code": string}.',
    ].join('\n'),
  },
  servers: [{ url: origin }],
  security: [{ ApiKey: [] }],
  paths: {
    '/v1/coach/focus': {
      get: {
        operationId: 'getCoachFocus',
        summary: 'Analysis focus items and interpretation rules for a weekly review',
        parameters: [
          {
            name: 'lang',
            in: 'query',
            required: false,
            description: 'Language the review should be written in.',
            schema: { type: 'string', enum: ['zh', 'en'], default: 'zh' },
          },
        ],
        responses: {
          '200': {
            description: 'Coaching guidance',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/CoachFocus' } } },
          },
          '400': { ...error, description: 'Bad lang (code: invalid_lang).' },
          ...commonErrors,
        },
      },
    },
    '/v1/coach/data': {
      get: {
        operationId: 'getCoachData',
        summary: 'Eight weeks of aggregated training data, in the format the in-app AI coach uses',
        parameters: [
          dateParam('week', 'Any date inside the focus week. Defaults to today. The window is that week plus the 7 before it.'),
        ],
        responses: {
          '200': {
            description: 'Weekly coach data',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/CoachData' } } },
          },
          '400': { ...error, description: 'Bad date (code: invalid_date).' },
          ...dataErrors,
        },
      },
    },
    '/v1/workouts': {
      get: {
        operationId: 'listWorkouts',
        summary: 'Individual logged exercise entries in a date range',
        parameters: [
          dateParam('from', 'First date, inclusive. Defaults to the Monday 7 weeks before the current week.'),
          dateParam('to', 'Last date, inclusive. Defaults to today.'),
        ],
        responses: {
          '200': {
            description: 'Entries, oldest first',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/WorkoutList' } } },
          },
          '400': { ...error, description: 'Bad date or range (code: invalid_date, invalid_range).' },
          ...dataErrors,
        },
      },
    },
    '/v1/profile': {
      get: {
        operationId: 'getProfile',
        summary: 'Current height and body weight',
        responses: {
          '200': {
            description: 'Body metrics',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Profile' } } },
          },
          ...dataErrors,
        },
      },
    },
  },
  components: {
    securitySchemes: {
      ApiKey: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
    },
    responses: {
      Error: {
        description: 'Error',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['error', 'code'],
              properties: { error: { type: 'string' }, code: { type: 'string' } },
            },
          },
        },
      },
    },
    schemas: {
      BodyMetrics: {
        type: 'object',
        properties: {
          heightCm: { type: ['number', 'null'] },
          weightKg: { type: ['number', 'null'] },
          entered: {
            type: 'object',
            description: 'As the lifter typed it, in their own units.',
            properties: {
              height: { type: ['string', 'null'], example: '175 cm' },
              weight: { type: ['string', 'null'], example: '72 kg' },
            },
          },
        },
      },
      Profile: {
        allOf: [
          { $ref: '#/components/schemas/BodyMetrics' },
          { type: 'object', properties: { syncedAt: { type: 'string', format: 'date-time' } } },
        ],
      },
      BodyweightTag: {
        type: ['string', 'null'],
        enum: ['BW+', 'BW-', null],
        description: 'BW+ = bodyweight plus added load (heavier = stronger). BW- = bodyweight minus assistance (heavier = less assistance = improvement).',
      },
      Workout: {
        type: 'object',
        properties: {
          date: { type: 'string', format: 'date' },
          movement: { type: 'string', description: 'Equipment + movement name, e.g. 啞鈴臥推 (dumbbell bench press).' },
          sets: { type: 'integer' },
          repsPerSet: { type: 'integer' },
          effectiveWeightKg: { type: 'number' },
          volumeKg: { type: 'number', description: 'effectiveWeightKg x sets x repsPerSet' },
          bodyweightTag: { $ref: '#/components/schemas/BodyweightTag' },
        },
      },
      WorkoutList: {
        type: 'object',
        properties: {
          syncedAt: { type: 'string', format: 'date-time' },
          timeZone: { type: 'string', example: 'Asia/Taipei' },
          from: { type: 'string', format: 'date' },
          to: { type: 'string', format: 'date' },
          count: { type: 'integer' },
          records: { type: 'array', items: { $ref: '#/components/schemas/Workout' } },
        },
      },
      MovementWeek: {
        type: 'object',
        properties: {
          movement: { type: 'string' },
          bodyweightTag: { $ref: '#/components/schemas/BodyweightTag' },
          sets: { type: 'integer', description: 'Weekly total across all sessions.' },
          totalReps: { type: 'integer', description: 'sets x reps-per-set, summed. Never reps in one set.' },
          topWeightKg: { type: 'number', description: 'Heaviest effective load that week.' },
          volumeKg: { type: 'number' },
        },
      },
      Week: {
        type: 'object',
        properties: {
          weekStart: { type: 'string', format: 'date', description: 'Monday' },
          weekEnd: { type: 'string', format: 'date', description: 'Sunday' },
          totalSets: { type: 'integer' },
          totalVolumeKg: { type: 'number' },
          movements: {
            type: 'array',
            description: 'Empty means a real zero-training week.',
            items: { $ref: '#/components/schemas/MovementWeek' },
          },
        },
      },
      CoachData: {
        type: 'object',
        properties: {
          syncedAt: { type: 'string', format: 'date-time' },
          timeZone: { type: 'string' },
          focusWeek: {
            type: 'object',
            properties: { start: { type: 'string', format: 'date' }, end: { type: 'string', format: 'date' } },
          },
          analysisRange: {
            type: 'object',
            properties: { start: { type: 'string', format: 'date' }, end: { type: 'string', format: 'date' } },
          },
          bodyMetrics: { $ref: '#/components/schemas/BodyMetrics' },
          dataRules: { type: 'array', items: { type: 'string' } },
          previousBlock: { type: 'array', items: { $ref: '#/components/schemas/Week' }, description: 'Weeks 1-4 of the window.' },
          recentBlock: { type: 'array', items: { $ref: '#/components/schemas/Week' }, description: 'Weeks 5-8; the last is the focus week.' },
          promptText: { type: 'string', description: 'The same data as one text block, exactly as the in-app AI coach receives it.' },
        },
      },
      FocusItem: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'muscle_group_balance' },
          title: { type: 'string' },
          instruction: { type: 'string' },
        },
      },
      CoachFocus: {
        type: 'object',
        properties: {
          language: { type: 'string', enum: ['zh', 'en'] },
          role: { type: 'string' },
          interpretationRules: { type: 'array', items: { type: 'string' } },
          dataRules: { type: 'array', items: { type: 'string' } },
          focusItems: { type: 'array', description: 'Cover these in order.', items: { $ref: '#/components/schemas/FocusItem' } },
          outputRules: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
});
