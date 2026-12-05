const assert = require('node:assert/strict');
const { removeMuteFromMember } = require('./mute');

function fixture(activeMutes, { voiceFailure = false, roleFailure = false, muteRole = null } = {}) {
  const removed = [];
  const actions = [];
  const voiceCalls = [];
  const errors = [];
  const logs = [];
  const role = muteRole || { id: 'mute-role', name: 'Kronix Mute' };
  const roleCache = new Map([[role.id, role]]);
  roleCache.find = (predicate) => [...roleCache.values()].find(predicate);
  const memberRoleCache = new Map([[role.id, role]]);
  const guild = {
    id: 'guild',
    roles: {
      cache: roleCache,
      fetch: async () => role,
    },
  };
  const member = {
    id: 'member',
    toString: () => '<@member>',
    roles: {
      cache: memberRoleCache,
      remove: async () => {
        if (roleFailure) throw new Error('role permission denied');
        member.roles.cache.delete(role.id);
      },
      add: async () => member.roles.cache.set(role.id, role),
    },
    voice: {
      channel: { id: 'voice' },
      setMute: async (muted) => {
        voiceCalls.push(muted);
        if (voiceFailure && !muted) throw new Error('voice permission denied');
      },
    },
  };
  const dependencies = {
    guild,
    member,
    type: 'todos',
    actor: { id: 'moderator', toString: () => '<@moderator>' },
    getSettings: () => ({ mute_role_id: null }),
    getActiveMutes: () => activeMutes,
    removeMute: (...args) => removed.push(args),
    saveModerationAction: (...args) => actions.push(args),
    sendLog: async (_guild, embed) => logs.push(embed),
    layoutEmbed: (_guildId, data) => data,
    logError: (...args) => errors.push(args),
  };
  return { dependencies, removed, actions, voiceCalls, errors, logs, member };
}

(async () => {
  const failedVoice = fixture([{ mute_type: 'voz' }], { voiceFailure: true });
  await assert.rejects(removeMuteFromMember(failedVoice.dependencies), /registro foi mantido/);
  assert.deepEqual(failedVoice.removed, [], 'a failed Discord unmute keeps the active mute record');
  assert.deepEqual(failedVoice.actions, [], 'a failed Discord unmute is not logged as successful');
  assert.equal(failedVoice.errors.length, 1, 'a Discord API failure is logged');

  const voiceOnly = fixture([{ mute_type: 'voz' }]);
  await removeMuteFromMember(voiceOnly.dependencies);
  assert.deepEqual(voiceOnly.voiceCalls, [false], 'voice-only mute is removed from the voice state');
  assert.equal(voiceOnly.removed.length, 1);
  assert.equal(voiceOnly.logs.length, 1);

  const chatOnly = fixture([{ mute_type: 'chat' }]);
  await removeMuteFromMember(chatOnly.dependencies);
  assert.deepEqual(chatOnly.voiceCalls, [], 'removing all active mutes does not clear unrelated voice mutes');
  assert.equal(chatOnly.removed[0][2], 'chat');

  const failedRole = fixture([{ mute_type: 'chat' }], { roleFailure: true });
  await assert.rejects(removeMuteFromMember(failedRole.dependencies), /registro foi mantido/);
  assert.deepEqual(failedRole.removed, [], 'a failed role removal keeps its active mute record');

  // Membro fora da call: o mute de voz não pode ser retirado agora, então fica pendente.
  const offline = fixture([{ mute_type: 'voz', reason: 'spam', applied_by: 'mod' }, { mute_type: 'chat' }]);
  offline.member.voice.channel = null;
  const deferred = [];
  offline.dependencies.deferVoiceUnmute = (...args) => deferred.push(args);
  await removeMuteFromMember(offline.dependencies);
  assert.deepEqual(offline.voiceCalls, [], 'não tenta desmutar a voz fora da call');
  assert.equal(deferred.length, 1, 'mute de voz fora da call vira desmute pendente');
  assert.equal(deferred[0][2].mute_type, 'voz');
  assert.deepEqual(offline.removed.map((args) => args[2]), ['chat'], 'mute de chat é removido normalmente');
  assert.equal(offline.actions.length, 2, 'as duas remoções ficam no histórico de moderação');

  console.log('Mute operation tests passed.');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
