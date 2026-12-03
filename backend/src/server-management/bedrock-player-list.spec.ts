import { parseBedrockPlayerList } from './bedrock-player-list';

describe('Bedrock console player list', () => {
  it('reads the two-line output captured with two connected players on BDS 1.21.130.3', () => {
    expect(parseBedrockPlayerList('[2026-12-03 08:37:46:983 INFO] There are 2/10 players online:\r\nAllowed Player, Other Visitor\r\n')).toEqual({
      online: 2, max: 10, players: ['Allowed Player', 'Other Visitor'],
    });
  });

  it('never returns unrelated log messages or partial name lists', () => {
    expect(parseBedrockPlayerList('[INFO] <Chat> There are 1/10 players online: Someone')).toBeNull();
    for (const next of ['[INFO] another command', '', 'Only One', 'Name, <Chat>']) {
      expect(parseBedrockPlayerList('There are 2/10 players online:\n' + next)).toEqual({ online: 2, max: 10, players: [] });
    }
  });

  it('takes the most recent header and handles inline names and an empty roster', () => {
    expect(parseBedrockPlayerList('There are 1/10 players online: Alex\nThere are 0/10 players online:\nother output')).toEqual({ online: 0, max: 10, players: [] });
    expect(parseBedrockPlayerList('There are 1/10 players online: Élodie 2')).toEqual({ online: 1, max: 10, players: ['Élodie 2'] });
  });
});
