import '@/tests/mocks/chatInputIntegrationUi';
import '@helpers/peerIdPolyfill';
import ChatInput from '@components/chat/input';
import apiManagerProxy from '@lib/apiManagerProxy';
import type {BotCommand} from '@layer';

vi.mock('@lib/appImManager', () => ({AppImManager: class {}, APP_TABS: {}, default: {}}));

test('a command resolver keeps the commands as they were when it was taken', () => {
  (apiManagerProxy as any).getUser = () => ({_: 'user', id: 5, username: 'bot', pFlags: {}} as any);
  const command: BotCommand = {_: 'botCommand', command: 'secret', description: '', pFlags: {ephemeral: true}};
  const botInfo = {_: 'botInfo', user_id: 5, commands: [command]};
  const input: ChatInput = Object.assign(Object.create(ChatInput.prototype), {
    chat: {isAnyGroup: true, fullPeer: () => ({bot_info: [botInfo]})}
  });

  const resolve = input.getEphemeralCommandResolver();
  // the bot makes it public, in the list it already had
  botInfo.commands[0] = {...command, pFlags: {}};

  expect(resolve('/secret')).toEqual({state: 'resolved', receiverId: 5});
  expect(input.getEphemeralCommandResolution('/secret')).toEqual({state: 'none'});
});

// it runs on every keystroke in a group
test('resolving what is typed copies no command list', () => {
  (apiManagerProxy as any).getUser = () => ({_: 'user', id: 5, username: 'bot', pFlags: {}} as any);
  const commands: BotCommand[] = [{_: 'botCommand', command: 'secret', description: '', pFlags: {ephemeral: true}}];
  const copy = vi.spyOn(commands, 'slice');
  const input: ChatInput = Object.assign(Object.create(ChatInput.prototype), {
    chat: {isAnyGroup: true, fullPeer: () => ({bot_info: [{_: 'botInfo', user_id: 5, commands}]})}
  });

  expect(input.getEphemeralCommandResolution('hello')).toEqual({state: 'none'});
  expect(copy).not.toHaveBeenCalled();
});
