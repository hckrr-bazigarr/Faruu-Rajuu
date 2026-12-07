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
        activeUsers[socket.id] = username;
        broadcastOnlineUsers();

        try {
            const result = await Message.updateMany(
                { user: { $ne: username }, status: 'sent' },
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
        activeUsers[socket.id] = newName;
        broadcastOnlineUsers();
    });

    socket.on('getSpecialNote', async (username) => {
        try {
            let noteDoc = await SpecialNote.findOne({ id: 'current_note' });
            if (noteDoc && noteDoc.note) {
                if (noteDoc.author !== username && !noteDoc.seenBy.includes(username)) {
                    socket.emit('showSpecialNote', { note: noteDoc.note, author: noteDoc.author });
                }
            }

            // Check Scratch Card
            let scratchDoc = await ScratchCard.findOne({ id: 'current_scratch' });
            if (scratchDoc && scratchDoc.message) {
                if (scratchDoc.author !== username && !scratchDoc.scratchedBy.includes(username)) {
                    socket.emit('showScratchCard', { message: scratchDoc.message, author: scratchDoc.author });
                }
            }
        } catch (err) {
            console.log('Get note error:', err);
        }
    });

    socket.on('setSpecialNote', async ({ note, author }) => {
        try {
            await SpecialNote.findOneAndUpdate(
                { id: 'current_note' },
                { note: note, author: author, seenBy: [] },
                { upsert: true, new: true }
            );
            socket.broadcast.emit('notifyNewNote', { note, author });
        } catch (err) {
            console.log('Set note error:', err);
        }
    });

    socket.on('markNoteAsSeen', async (username) => {
        try {
            await SpecialNote.findOneAndUpdate(
                { id: 'current_note' },
                { $addToSet: { seenBy: username } }
            );
        } catch (err) {
            console.log('Mark seen error:', err);
        }
    });

    // SCRATCH CARD EVENTS
    socket.on('setScratchCard', async ({ message, author }) => {
        try {
            await ScratchCard.findOneAndUpdate(
                { id: 'current_scratch' },
                { message: message, author: author, scratchedBy: [] },
                { upsert: true, new: true }
            );
            socket.broadcast.emit('notifyNewScratchCard', { message, author });
        } catch (err) {
            console.log('Set scratch error:', err);
        }
    });

    socket.on('markScratchAsSeen', async (username) => {
        try {
            await ScratchCard.findOneAndUpdate(
                { id: 'current_scratch' },
                { $addToSet: { scratchedBy: username } }
            );
        } catch (err) {
            console.log('Mark scratch seen error:', err);
        }
    });

    try {
        const PAGE_SIZE = 40;
        const totalCount = await Message.countDocuments();
        const skipCount = Math.max(0, totalCount - PAGE_SIZE);
        const recentMessages = await Message.find({}, { image: 0 })
            .sort({ timestamp: 1, _id: 1 })
            .skip(skipCount)
            .limit(PAGE_SIZE)
            .lean();

        const formatted = recentMessages.map(m => ({
            ...m,
            image: '',
            hasImage: Boolean(m.image || m.hasImage)
        }));

        socket.emit('loadHistory', {
            messages: formatted,
            hasMoreOlder: skipCount > 0,
            oldestTimestamp: formatted.length > 0 ? formatted[0].timestamp : null
        });
    } catch (err) {
        console.log('History load error:', err);
    }

    socket.on('loadOlderMessages', async ({ beforeTimestamp, excludeIds = [] }) => {
        try {
            const query = beforeTimestamp ? { timestamp: { $lt: new Date(beforeTimestamp) } } : {};
            const olderDocs = await Message.find(query, { image: 0 })
                .sort({ timestamp: -1, _id: -1 })
                .limit(40)
                .lean();

            const filtered = olderDocs
                .filter(m => !excludeIds.includes(m.id))
                .reverse()
                .map(m => ({
                    ...m,
                    image: '',
                    hasImage: Boolean(m.image || m.hasImage)
                }));

            const remainingCount = filtered.length > 0
                ? await Message.countDocuments({ timestamp: { $lt: new Date(filtered[0].timestamp) } })
                : 0;

            socket.emit('olderMessagesLoaded', {
                messages: filtered,
                hasMoreOlder: remainingCount > 0
            });
        } catch (err) {
            console.log('Load older error:', err);
        }
    });

    socket.on('fetchMessageImage', async (messageId) => {
        try {
            const doc = await Message.findOne({ id: messageId }, { id: 1, image: 1 }).lean();
            if (doc && doc.image) {
                socket.emit('messageImageLoaded', { id: doc.id, image: doc.image });
            }
        } catch (err) {
            console.log('Fetch image error:', err);
        }
    });

    socket.on('chatMessage', async (data) => {
        try {
            const uniqueNames = [...new Set(Object.values(activeUsers))];
            const otherUsersOnline = uniqueNames.filter(name => name !== data.user);
            
            const msgStatus = otherUsersOnline.length > 0 ? 'delivered' : 'sent';
            const uniqueMsgId = 'msg_' + Date.now() + '_' + Math.random().toString(36).substring(2, 11) + '_' + Math.random().toString(36).substring(2, 7);

            const newMessage = new Message({
                id: uniqueMsgId,
                user: data.user,
                text: data.text || '',
                image: data.image || '',
                replyTo: data.replyTo || null,
                edited: false,
                status: msgStatus,
                reactions: {},
                timestamp: new Date()
            });

            await newMessage.save();
            const outMsg = newMessage.toObject();
            if (outMsg.image) {
                outMsg.hasImage = true;
            }
            io.emit('message', outMsg);
        } catch (err) {
            console.log('❌ MESSAGE SAVE ERROR:', err);
        }
    });

    socket.on('reactMessage', async ({ id, user, emoji }) => {
        try {
            const message = await Message.findOne({ id });
            if (message) {
                if (!message.reactions) message.reactions = {};
                if (message.reactions[user] === emoji) {
                    delete message.reactions[user];
                } else {
                    message.reactions[user] = emoji;
                }
                message.markModified('reactions');
                await message.save();
                io.emit('messageReacted', { id, reactions: message.reactions });
            }
        } catch (err) {
            console.log('Reaction error:', err);
        }
    });

    socket.on('markAsRead', async (readerUsername) => {
        try {
            const unreadCount = await Message.countDocuments({ user: { $ne: readerUsername }, status: { $ne: 'read' } });
            if (unreadCount > 0) {
                await Message.updateMany(
                    { user: { $ne: readerUsername }, status: { $ne: 'read' } },
                    { status: 'read' }
                );
                io.emit('messagesReadUpdate', { reader: readerUsername });
            }
        } catch (err) {
            console.log('Mark read error:', err);
        }
    });

    socket.on('editMessage', async ({ id, text }) => {
        try {
            await Message.findOneAndUpdate({ id }, { text, edited: true });
            io.emit('messageUpdated', { id, text });
        } catch (err) {
            console.log('Edit error:', err);
        }
    });

    socket.on('deleteEveryone', async (id) => {
        try {
            await Message.findOneAndUpdate({ id }, { text: '🚫 This message was deleted', reactions: {} });
            io.emit('messageDeletedEveryone', id);
        } catch (err) {
            console.log('Delete error:', err);
        }
    });

    socket.on('typing', (user) => {
        socket.broadcast.emit('displayTyping', user);
    });

    socket.on('stopTyping', () => {
        socket.broadcast.emit('hideTyping');
    });

    socket.on('callUser', (data) => {
        socket.broadcast.emit('incomingCall', { signal: data.signalData, from: data.from });
    });

    socket.on('answerCall', (data) => {
        socket.broadcast.emit('callAccepted', data.signal);
    });

    socket.on('iceCandidate', (data) => {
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
