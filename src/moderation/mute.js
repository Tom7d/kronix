async function removeMuteFromMember({
  guild,
  member,
  type,
  actor,
  getSettings,
  getActiveMutes,
  removeMute,
  saveModerationAction,
  sendLog,
  layoutEmbed,
  logError,
  deferVoiceUnmute,
}) {
  const guildId = guild.id;
  const settings = getSettings(guildId);
  const muteTypes = type === 'todos' ? ['chat', 'voz', 'todos'] : [type];
  const activeMutes = getActiveMutes(guildId, member.id)
    .filter((mute) => muteTypes.includes(mute.mute_type));
  if (!activeMutes.length) throw new Error('Esse usuario nao possui esse tipo de mute ativo.');

  const removesChatMute = activeMutes.some((mute) => ['chat', 'todos'].includes(mute.mute_type));
  const removesVoiceMute = activeMutes.some((mute) => ['voz', 'todos'].includes(mute.mute_type));
  let muteRole = null;
  let hasMuteRole = false;
  if (removesChatMute) {
    muteRole = settings.mute_role_id
      ? guild.roles.cache.get(settings.mute_role_id) || await guild.roles.fetch(settings.mute_role_id).catch(() => null)
      : guild.roles.cache.find((role) => role.name === 'Kronix Mute');
    if (!muteRole) {
      throw new Error('O cargo de mute não foi encontrado; o registro foi mantido. Configure novamente o cargo de mute.');
    }
    hasMuteRole = member.roles.cache.has(muteRole.id);
  }

  let voiceUnmuted = false;
  let roleRemoved = false;
  try {
    if (removesVoiceMute && member.voice.channel) {
      await member.voice.setMute(false, 'Mute removido manualmente');
      voiceUnmuted = true;
    }
    if (hasMuteRole) {
      await member.roles.remove(muteRole, 'Mute removido manualmente');
      roleRemoved = true;
    }
  } catch (error) {
    if (voiceUnmuted) {
      try {
        await member.voice.setMute(true, 'Reversão após falha ao remover mute');
      } catch (rollbackError) {
        logError('unmute-voice-rollback', rollbackError, `guild=${guildId} user=${member.id}`);
      }
    }
    if (roleRemoved) {
      try {
        await member.roles.add(muteRole, 'Reversão após falha ao remover mute');
      } catch (rollbackError) {
        logError('unmute-role-rollback', rollbackError, `guild=${guildId} user=${member.id}`);
      }
    }
    logError('desmute', error, `guild=${guildId} user=${member.id}`);
    throw new Error(`Não foi possível remover o mute; o registro foi mantido. Verifique as permissões e a hierarquia do cargo do bot. (${error.message})`);
  }

  // O mute de voz do servidor continua valendo fora da call, mas só pode ser retirado com o membro
  // em uma call. Nesse caso o registro vira "desmute pendente" e é concluído quando ele entrar.
  const voicePending = removesVoiceMute && !member.voice?.channel && typeof deferVoiceUnmute === 'function';
  for (const mute of activeMutes) {
    if (voicePending && ['voz', 'todos'].includes(mute.mute_type)) deferVoiceUnmute(guildId, member.id, mute);
    else removeMute(guildId, member.id, mute.mute_type);
    saveModerationAction(guildId, member.id, 'mute_removido', mute.mute_type, 'Removido manualmente', null, actor.id);
  }
  await sendLog(guild, layoutEmbed(guildId, {
    setTitle: 'Mute removido',
    setDescription: `${actor} removeu o mute de ${member}.`,
    addFields: [
      { name: 'Usuario', value: `${member}`, inline: true },
      { name: 'Tipo', value: type, inline: true },
      { name: 'Responsavel', value: `${actor}`, inline: true },
    ],
  }, 'moderacao'));
}

module.exports = { removeMuteFromMember };
