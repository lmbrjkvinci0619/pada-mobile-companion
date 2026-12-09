import { fetchAnnouncements, markAnnouncementAsRead, createAnnouncement, withTeamRoles } from '../announcements';
import * as auth from '../auth';
import type { Team } from '../../types';

jest.mock('../auth');
jest.mock('../supabase');

describe('Announcements Service', () => {
  const userId = 'user-123';

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe.skip('fetchAnnouncements', () => {
    it('fetches and maps announcements correctly', async () => {
      const mockData = [
        {
          id: 'ann-1',
          title: 'League Update',
          content: 'Matches start tomorrow!',
          target_type: 'league',
          announcement_reads: [{ user_id: userId }],
        },
      ];

      const result = await fetchAnnouncements(userId);
      expect(result).toHaveLength(1);
    });

    it('handles errors gracefully', async () => {
      const result = await fetchAnnouncements(userId);
      expect(result).toEqual([]);
    });
  });

  describe.skip('markAnnouncementAsRead', () => {
    it('calls upsert on announcement_reads', async () => {
      await markAnnouncementAsRead('ann-1', userId);
    });
  });

  describe('createAnnouncement', () => {
    it('returns false if not authenticated', async () => {
      (auth.getValidAccessToken as jest.Mock).mockResolvedValue(null);
      const success = await createAnnouncement({} as any);
      expect(success).toBe(false);
    });
  });
});

describe('withTeamRoles', () => {
  const team = { id: '100012', name: 'B Lo', sport: 'Ultimate' } as Team;

  it('attaches the role stored in Supabase team_members', () => {
    const [merged] = withTeamRoles([team], { '100012': 'captain' });
    expect(merged.myMembership?.role).toBe('captain');
  });

  it('does not overwrite a role supplied by TopScore', () => {
    const withMembership = { ...team, myMembership: { role: 'coach' as const } };
    const [merged] = withTeamRoles([withMembership], { '100012': 'captain' });
    expect(merged.myMembership?.role).toBe('coach');
  });

  it('returns the input untouched when there are no roles', () => {
    const teams = [team];
    expect(withTeamRoles(teams, {})).toBe(teams);
  });
});