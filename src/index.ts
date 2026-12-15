import { init as finit, exit as fexit } from './modules/handler';
import { init as vinit, exit as vexit } from './modules/command';
import { init as uinit, exit as uexit } from './modules/ui';
import { init as einit, exit as eexit } from './modules/exports';
import { init as cinit, exit as cexit } from './modules/code-editor';

interface PluginInfo {
    id: string;
    name: string;
    description: string;
}

interface Plugin {
    init: () => Promise<void>;
    exit: () => Promise<void>;
    info: PluginInfo;
}

let starting: Promise<void> | undefined;

export function init() {
    return starting ??= start();
}

async function start() {
    await finit();
    await vinit();
    await uinit();
    await einit();
    await cinit();
    console.log('ST-Prompt-Template initialized');
}

export async function exit() {
    if (!starting) return;
    // Even a partially failed start may have installed generation listeners.
    await starting.catch(() => {});
    await fexit();
    await vexit();
    await uexit();
    await eexit();
    await cexit();
    starting = undefined;
    console.log('ST-Prompt-Template exited');
}

export const info: PluginInfo = {
    id: 'ST-Prompt-Template',
    name: 'Prompt Template',
    description: '',
};

const plugin: Plugin = {
    init,
    exit,
    info,
};

export default plugin;

// jQuery
$(async () => {
    await init();
});
