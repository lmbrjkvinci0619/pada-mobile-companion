import { fetchCurrentUser, fetchEvent, fetchGameById, fetchTeam, fetchTeams } from '../topscore';

// Mock getValidAccessToken
jest.mock('../auth', () => ({
  getValidAccessToken: jest.fn().mockResolvedValue('fake-token'),
}));

// Mock USE_MOCK_DATA to false for these tests
jest.mock('../../constants/mockData', () => ({
  USE_MOCK_DATA: false,
  MOCK_USER: {},
  MOCK_TEAMS: [],
  MOCK_EVENTS: [],
}));

describe('TopScore Service', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (global as any).fetch = jest.fn();
  });

  describe('fetchCurrentUser', () => {
    it('maps TopScore user correctly', async () => {
      // Per TopScore API spec v1.0, the response wrapper contains:
      // For single-object endpoints like /api/persons/me, result is the object itself (not an array)
      // { status: 200, count: 1, result: { person_id: 123, ... }, errors: [] }
      const apiResponse = {
        result: {
          person_id: 123,
          first_name: 'John',
          last_name: 'Doe',
          email: 'john@example.com',
          avatar_url: 'https://avatar.url',
        },
        status: 200,
        count: 1,
        errors: [],
      };

      ((global as any).fetch as jest.Mock).mockResolvedValue({
        ok: true,
        text: async () => JSON.stringify(apiResponse),
        json: async () => apiResponse,
      });

      const user = await fetchCurrentUser();
      expect(user.firstName).toBe('John');
      expect(user.id).toBe('123');
      expect((global as any).fetch).toHaveBeenCalledWith(expect.stringContaining('/api/persons/me'), expect.any(Object));
    });
  });

  describe('fetchTeams', () => {
    it('maps TopScore teams correctly', async () => {
      // Per TopScore API spec v1.0, result is an array of team objects
      const apiResponse = {
        result: [
          {
            id: 789,
            name: 'Disc Doctors',
            division: 'Mixed',
            record: { wins: 5, losses: 2 },
          },
        ],
        status: 200,
        count: 1,
        errors: [],
      };

      ((global as any).fetch as jest.Mock).mockResolvedValue({
        ok: true,
        text: async () => JSON.stringify(apiResponse),
        json: async () => apiResponse,
      });

      const result = await fetchTeams({ personId: '123' });
      expect(result.data).toHaveLength(1);
      expect(result.data[0].name).toBe('Disc Doctors');
      expect(result.data[0].wins).toBe(5);
    });

    it('requests teams for the given person', async () => {
      const apiResponse = { result: [], status: 200, count: 0, errors: [] };
      ((global as any).fetch as jest.Mock).mockResolvedValue({
        ok: true,
        text: async () => JSON.stringify(apiResponse),
        json: async () => apiResponse,
      });

      await fetchTeams({ personId: '223042' });

      expect((global as any).fetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/teams?'),
        expect.any(Object),
      );
      const requestedUrl = ((global as any).fetch as jest.Mock).mock.calls[0][0] as string;
      expect(requestedUrl).toContain('person_id=223042');
    });

    it('does not call the API without a scope', async () => {
      // /api/teams without id/event_id/person_id/slug returns 400.
      const result = await fetchTeams();
      expect(result.data).toHaveLength(0);
      expect((global as any).fetch).not.toHaveBeenCalled();
    });
  });

  describe('single-resource lookups', () => {
    // TopScore wraps single-record lookups in the envelope's result ARRAY.
    // The unwrapped payload is therefore [record], not record.
    function mockResponse(result: unknown) {
      const apiResponse = { result, status: 200, count: 1, errors: [] };
      ((global as any).fetch as jest.Mock).mockResolvedValue({
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () => JSON.stringify(apiResponse),
        json: async () => apiResponse,
      });
    }

    it('unwraps /api/games/show into a single game', async () => {
      mockResponse([
        {
          id: 2064032,
          start_date: '2026-11-07',
          start_time: '11:45:00',
          home_team_description: '08 Teammates',
          away_team_description: 'Lucky 13',
          home_score: 13,
          away_score: 9,
          event_id: 176618,
          event_name: 'Philly Pups Fall Competitive 2026',
          field_name: 'Edgely #A',
        },
      ]);

      const game = await fetchGameById('2064032');

      expect(game).not.toBeNull();
      expect(game!.id).toBe('2064032');
      expect(game!.title).toContain('08 Teammates');
      expect(game!.startDate).toContain('2026-11-07');
      expect(game!.score?.homeScore).toBe(13);
      expect(game!.score?.awayScore).toBe(9);
    });

    it('unwraps /api/events?id= into a single event', async () => {
      mockResponse([
        {
          id: 176618,
          name: 'Philly Pups Fall Competitive 2026',
          start: '2026-09-03',
          end: '2026-11-07',
          type: 'league',
        },
      ]);

      const event = await fetchEvent('176618');

      expect(event).toBeDefined();
      expect(event!.id).toBe('176618');
      expect(event!.title).toBe('Philly Pups Fall Competitive 2026');
      expect(event!.startDate).toContain('2026-09-03');
    });

    it('unwraps /api/teams/show into a single team', async () => {
      mockResponse([
        {
          id: 371617,
          name: 'Lucky 13 - Bridget and John',
          slug: 'lucky-13',
        },
      ]);

      const team = await fetchTeam('371617');

      expect(team).toBeDefined();
      expect(team!.id).toBe('371617');
      expect(team!.name).toBe('Lucky 13 - Bridget and John');
    });
  });
});
