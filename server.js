const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const mongoose = require('mongoose');

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
    maxHttpBufferSize: 10 * 1024 * 1024
});

app.use(express.static(__dirname));

const MONGO_URI = process.env.MONGO_URI || "mongodb+srv://blackbolttin_db_user:mNJ6H5ZrEXx3PDwX@cluster0.nudw9ta.mongodb.net/?retryWrites=true&w=majority";

mongoose.connect(MONGO_URI)
    .then(() => console.log('MongoDB successfully connected! 🚀'))
    .catch(err => console.log('MongoDB connection error:', err));

const messageSchema = new mongoose.Schema({
    id: { type: String, unique: true, required: true },
    user: { type: String, required: true },
    text: { type: String, default: '' },
    image: { type: String, default: '' },
    replyTo: { type: Object, default: null },
    edited: { type: Boolean, default: false },
    status: { type: String, default: 'sent' },
    reactions: { type: Object, default: {} },
    timestamp: { type: Date, default: Date.now }
});

const Message = mongoose.model('Message', messageSchema);

const specialNoteSchema = new mongoose.Schema({
    id: { type: String, default: 'current_note', unique: true },
    note: { type: String, default: '' },
    author: { type: String, default: '' },
    seenBy: { type: [String], default: [] }
});
const SpecialNote = mongoose.model('SpecialNote', specialNoteSchema);

// SCRATCH CARD SCHEMA
const scratchCardSchema = new mongoose.Schema({
    id: { type: String, default: 'current_scratch', unique: true },
    message: { type: String, default: '' },
    author: { type: String, default: '' },
    scratchedBy: { type: [String], default: [] }
});
const ScratchCard = mongoose.model('ScratchCard', scratchCardSchema);

const activeUsers = {};

function broadcastOnlineUsers() {
    const uniqueNames = [...new Set(Object.values(activeUsers))];
    io.emit('onlineUsersList', uniqueNames);
}

io.on('connection', async (socket) => {

    socket.on('userJoined', async (username) => {
        if (!username) return;
        const cleanUser = String(username).trim();
        if (!cleanUser) return;

        activeUsers[socket.id] = cleanUser;
        broadcastOnlineUsers();

        try {
            const result = await Message.updateMany(
                { user: { $ne: cleanUser }, status: 'sent' },
                { status: 'delivered' }
            );
            if (result.modifiedCount > 0) {
                io.emit('messagesStatusUpdate');
            }
        } catch (err) {
            console.log('Update delivered status error:', err);
        }
    });

    socket.on('updateUsername', ({ oldName, newName }) => {
        if (!newName) return;
        const cleanNewName = String(newName).trim();
        if (!cleanNewName) return;
        activeUsers[socket.id] = cleanNewName;
        broadcastOnlineUsers();
    });

    socket.on('getSpecialNote', async (username) => {
        try {
            const cleanUser = String(username || '').trim();
            let noteDoc = await SpecialNote.findOne({ id: 'current_note' });
            if (noteDoc && noteDoc.note) {
                if (noteDoc.author !== cleanUser && !noteDoc.seenBy.includes(cleanUser)) {
                    socket.emit('showSpecialNote', { note: noteDoc.note, author: noteDoc.author });
                }
            }

            // Check Scratch Card
            let scratchDoc = await ScratchCard.findOne({ id: 'current_scratch' });
            if (scratchDoc && scratchDoc.message) {
                if (scratchDoc.author !== cleanUser && !scratchDoc.scratchedBy.includes(cleanUser)) {
                    socket.emit('showScratchCard', { message: scratchDoc.message, author: scratchDoc.author });
                }
            }
        } catch (err) {
            console.log('Get note error:', err);
        }
    });

    socket.on('setSpecialNote', async ({ note, author }) => {
        try {
            const cleanNote = String(note || '').trim();
            const cleanAuthor = String(author || '').trim();
            if (!cleanNote) return;

            await SpecialNote.findOneAndUpdate(
                { id: 'current_note' },
                { note: cleanNote, author: cleanAuthor, seenBy: [] },
                { upsert: true, new: true }
            );
            socket.broadcast.emit('notifyNewNote', { note: cleanNote, author: cleanAuthor });
        } catch (err) {
            console.log('Set note error:', err);
        }
    });

    socket.on('markNoteAsSeen', async (username) => {
        try {
            const cleanUser = String(username || '').trim();
            if (!cleanUser) return;
            await SpecialNote.findOneAndUpdate(
                { id: 'current_note' },
                { $addToSet: { seenBy: cleanUser } }
            );
        } catch (err) {
            console.log('Mark seen error:', err);
        }
    });

    // SCRATCH CARD EVENTS
    socket.on('setScratchCard', async ({ message, author }) => {
        try {
            const cleanMsg = String(message || '').trim();
            const cleanAuthor = String(author || '').trim();
            if (!cleanMsg) return;

            await ScratchCard.findOneAndUpdate(
                { id: 'current_scratch' },
                { message: cleanMsg, author: cleanAuthor, scratchedBy: [] },
                { upsert: true, new: true }
            );
            socket.broadcast.emit('notifyNewScratchCard', { message: cleanMsg, author: cleanAuthor });
        } catch (err) {
            console.log('Set scratch error:', err);
        }
    });

    socket.on('markScratchAsSeen', async (username) => {
        try {
            const cleanUser = String(username || '').trim();
            if (!cleanUser) return;
            await ScratchCard.findOneAndUpdate(
                { id: 'current_scratch' },
                { $addToSet: { scratchedBy: cleanUser } }
            );
        } catch (err) {
            console.log('Mark scratch seen error:', err);
        }
    });

    try {
        const allMessages = await Message.find().read('primary').sort({ timestamp: 1, _id: 1 });

        if (allMessages.length > 70) {
            const recentMessages = allMessages.slice(-70);
            socket.emit('loadHistory', recentMessages);
            setTimeout(() => {
                socket.emit('loadHistory', allMessages);
            }, 800);
        } else {
            socket.emit('loadHistory', allMessages);
        }
    } catch (err) {
        console.log('History load error:', err);
    }

    socket.on('chatMessage', async (data) => {
        try {
            if (!data || !data.user) return;
            const cleanUser = String(data.user).trim();
            const cleanText = typeof data.text === 'string' ? data.text.trim() : '';
            const cleanImage = typeof data.image === 'string' ? data.image : '';
            if (!cleanText && !cleanImage) return;

            if (!activeUsers[socket.id]) {
                activeUsers[socket.id] = cleanUser;
                broadcastOnlineUsers();
            }

            const uniqueNames = [...new Set(Object.values(activeUsers))];
            const otherUsersOnline = uniqueNames.filter(name => name !== cleanUser);

            const msgStatus = otherUsersOnline.length > 0 ? 'delivered' : 'sent';
            const uniqueMsgId = 'msg_' + Date.now() + '_' + Math.random().toString(36).substring(2, 11) + '_' + Math.random().toString(36).substring(2, 7);

            const newMessage = new Message({
                id: uniqueMsgId,
                user: cleanUser,
                text: cleanText,
                image: cleanImage,
                replyTo: data.replyTo || null,
                edited: false,
                status: msgStatus,
                reactions: {},
                timestamp: new Date()
            });

            await newMessage.save();
            io.emit('message', newMessage);
        } catch (err) {
            console.log('❌ MESSAGE SAVE ERROR:', err);
        }
    });

    socket.on('reactMessage', async ({ id, user, emoji }) => {
        try {
            const cleanId = String(id || '').trim();
            const cleanEmoji = String(emoji || '').trim();
            const cleanUser = String(user || '').trim();
            if (!cleanId || !cleanUser || !cleanEmoji) return;

            const message = await Message.findOne({ id: cleanId });
            if (message) {
                if (message.text === '🚫 This message was deleted') return;
                if (!message.reactions || typeof message.reactions !== 'object' || Array.isArray(message.reactions)) {
                    message.reactions = {};
                }
                if (message.reactions[cleanUser] === cleanEmoji) {
                    delete message.reactions[cleanUser];
                } else {
                    message.reactions[cleanUser] = cleanEmoji;
                }
                message.markModified('reactions');
                await message.save();
                io.emit('messageReacted', { id: cleanId, reactions: message.reactions });
            }
        } catch (err) {
            console.log('Reaction error:', err);
        }
    });

    socket.on('markAsRead', async (readerUsername) => {
        try {
            const cleanReader = String(readerUsername || '').trim();
            if (!cleanReader) return;

            const unreadCount = await Message.countDocuments({ user: { $ne: cleanReader }, status: { $ne: 'read' } });
            if (unreadCount > 0) {
                await Message.updateMany(
                    { user: { $ne: cleanReader }, status: { $ne: 'read' } },
                    { status: 'read' }
                );
                io.emit('messagesReadUpdate', { reader: cleanReader });
            }
        } catch (err) {
            console.log('Mark read error:', err);
        }
    });

    socket.on('editMessage', async ({ id, text }) => {
        try {
            const cleanId = String(id || '').trim();
            const cleanText = String(text || '').trim();
            if (!cleanId || !cleanText) return;

            const existing = await Message.findOne({ id: cleanId });
            if (!existing || existing.text === '🚫 This message was deleted') return;

            await Message.findOneAndUpdate({ id: cleanId }, { text: cleanText, edited: true });
            io.emit('messageUpdated', { id: cleanId, text: cleanText });
        } catch (err) {
            console.log('Edit error:', err);
        }
    });

    socket.on('deleteEveryone', async (id) => {
        try {
            const cleanId = String(id || '').trim();
            if (!cleanId) return;

            const updated = await Message.findOneAndUpdate(
                { id: cleanId },
                { text: '🚫 This message was deleted', image: '', reactions: {} },
                { new: true }
            );
            if (updated) {
                io.emit('messageDeletedEveryone', cleanId);
            }
        } catch (err) {
            console.log('Delete error:', err);
        }
    });

    socket.on('typing', (user) => {
        if (!user) return;
        socket.broadcast.emit('displayTyping', String(user).trim());
    });

    socket.on('stopTyping', () => {
        socket.broadcast.emit('hideTyping');
    });

    socket.on('callUser', (data) => {
        if (!data) return;
        socket.broadcast.emit('incomingCall', { signal: data.signalData, from: data.from });
    });

    socket.on('answerCall', (data) => {
        if (!data) return;
        socket.broadcast.emit('callAccepted', data.signal);
    });

    socket.on('iceCandidate', (data) => {
        if (!data) return;
        socket.broadcast.emit('iceCandidate', data);
    });

    socket.on('endCall', () => {
        socket.broadcast.emit('callEnded');
    });

    socket.on('disconnect', () => {
        delete activeUsers[socket.id];
        broadcastOnlineUsers();
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on port ${PORT}`);
});
