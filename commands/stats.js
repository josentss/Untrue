import { authorizeStatsOwner, senderIdentity } from '../core/identity.js';
export class StatsManager {
    constructor(maxUsers=10000) {
        this.maxUsers=maxUsers;
        this.saturated=false;
        this.startTime = new Date();
        this.totalCommands = 0;
        this.uniqueUsers = new Set();
    }

    recordCommand(commandName, userId) {
        this.totalCommands++;
        if(this.uniqueUsers.size<this.maxUsers)this.uniqueUsers.add(userId);
        else if(!this.uniqueUsers.has(userId))this.saturated=true;
    }

    getStats() {
        const uptime = Date.now() - this.startTime;
        const hours = Math.floor(uptime / (1000 * 60 * 60));
        const minutes = Math.floor((uptime % (1000 * 60 * 60)) / (1000 * 60));
        const memoryMB = (process.memoryUsage().rss / 1024 / 1024).toFixed(2);

        return {
            uptime: hours === 0 ? `${minutes}m` : `${hours}h ${minutes}m`,
            totalCommands: this.totalCommands,
            uniqueUsers: this.uniqueUsers.size,
            usersLowerBound:this.saturated,
            memoryUsage: `${memoryMB} MB`
        };
    }

    resetStats() {
        this.totalCommands = 0;
        this.uniqueUsers.clear();
        this.saturated=false;
        this.startTime = new Date();
    }
}

const statsManager = new StatsManager();


export async function statsCommand(sock, m, args) {
    const remoteJid = m.key.remoteJid;
    const participant = m.key.participant;

    try {
        if (!await authorizeStatsOwner(m.key, process.env.BOT_OWNER_JID, sock.signalRepository?.lidMapping)) {
            await sock.sendMessage(remoteJid, {
                text: 'Este comando solo está disponible para el creador.'
            }, { quoted: m });
            return;
        }

        const stats = statsManager.getStats();
        let text = `*Estadísticas*\n\n`;
        text += `Uptime: ${stats.uptime}\n`;
        text += `Memoria: ${stats.memoryUsage}\n`;
        text += `Usuarios: ${stats.usersLowerBound?'≥ ':''}${stats.uniqueUsers}\n`;
        text += `Comandos: ${stats.totalCommands}`;

        if (args[0] === 'reset') {
            statsManager.resetStats();
            text += '\n\nEstadísticas reiniciadas.';
        }

        await sock.sendMessage(remoteJid, { text }, { quoted: m });

        const userToRecord = senderIdentity(m.key) || participant || remoteJid;
        statsManager.recordCommand('stats', userToRecord);

    } catch (error) {
        console.error('Error in stats:', error.message);
        await sock.sendMessage(remoteJid, {
            text: 'Error al obtener estadísticas.'
        }, { quoted: m });
    }
}

export function recordCommandUsage(commandName, userId) {
    statsManager.recordCommand(commandName, userId);
}

export function getStats() {
    return statsManager.getStats();
}
