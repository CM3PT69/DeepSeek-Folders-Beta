(function () {
    'use strict';

    // ========== IndexedDB ==========
    const DB_NAME = 'dsf-folders-db';
    const DB_VERSION = 1;
    let db = null;

    function openDB() {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(DB_NAME, DB_VERSION);
            request.onupgradeneeded = (e) => {
                const db = e.target.result;
                if (!db.objectStoreNames.contains('state')) {
                    db.createObjectStore('state');
                }
            };
            request.onsuccess = (e) => {
                db = e.target.result;
                resolve(db);
            };
            request.onerror = (e) => {
                reject(e.target.error);
            };
        });
    }

    function loadState() {
        return new Promise((resolve, reject) => {
            if (!db) return reject('DB not open');
            const tx = db.transaction('state', 'readonly');
            const store = tx.objectStore('state');
            const request = store.get('data');
            request.onsuccess = () => {
                resolve(request.result || null);
            };
            request.onerror = () => reject(request.error);
        });
    }

    function saveState(data) {
        if (!db) return;
        const tx = db.transaction('state', 'readwrite');
        const store = tx.objectStore('state');
        // Всегда сохраняем глубокую копию, чтобы избежать Xray-оберток
        store.put(JSON.parse(JSON.stringify(data)), 'data');
    }

    // ========== Данные ==========
    let demoData = {
        root: {
            folders: [],
            chats: []
        }
    };

    let isRendering = false;
    let containerObserver = null;

    function getPinnedHeader() {
        const container = getChatContainer();
        if (!container) return null;

        const allElements = container.querySelectorAll('*');
        for (const el of allElements) {
            const text = el.textContent?.trim() || '';
            if (text.startsWith('Pinned') && text.length <= 30) {
                if (el.querySelector('svg') || el.tagName === 'DIV' || el.tagName === 'SPAN') {
                    return el;
                }
            }
        }
        return null;
    }

    function getChatContainer() {
        return document.querySelector('._3098d02') ||
               document.querySelector('[class*="chat-list"]') ||
               document.querySelector('[class*="conversation-list"]') ||
               document.querySelector('[class*="sidebar"] [class*="list"]') ||
               null;
    }

    function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    // ========== Вспомогательные функции для данных ==========
    function findItemById(id, list) {
        for (const item of list) {
            if (item.id === id) return item;
            if (item.children) {
                const found = findItemById(id, item.children);
                if (found) return found;
            }
        }
        return null;
    }

    function removeItemById(id, list) {
        for (let i = 0; i < list.length; i++) {
            if (list[i].id === id) {
                return list.splice(i, 1)[0];
            }
            if (list[i].children) {
                const removed = removeItemById(id, list[i].children);
                if (removed) return removed;
            }
        }
        return null;
    }

    function addItemToFolder(folderId, item, list) {
        for (const el of list) {
            if (el.id === folderId) {
                if (!el.children) el.children = [];
                el.children.push(item);
                return true;
            }
            if (el.children) {
                if (addItemToFolder(folderId, item, el.children)) return true;
            }
        }
        return false;
    }

    // ========== Модальное окно создания/переименования ==========
    function showCreateFolderModal(onConfirm) {
        const overlay = document.createElement('div');
        overlay.className = 'dsf-modal-overlay';
        document.body.appendChild(overlay);

        const modal = document.createElement('div');
        modal.className = 'dsf-modal';
        modal.innerHTML = `
            <div class="ds-input ds-input--none ds-input--bordered ds-input--l" style="--ds-input-padding: 0 20px 0 16px;">
                <input type="text" class="ds-input__input" placeholder="Название папки" autofocus>
            </div>
            <div style="display:flex;justify-content:flex-end;gap:8px;">
                <button class="dsf-btn-cancel">Отмена</button>
                <button class="dsf-btn-create">Создать</button>
            </div>
        `;
        document.body.appendChild(modal);

        const input = modal.querySelector('.ds-input__input');
        const cancelBtn = modal.querySelector('.dsf-btn-cancel');
        const createBtn = modal.querySelector('.dsf-btn-create');

        function close() {
            modal.remove();
            overlay.remove();
            document.removeEventListener('keydown', escHandler);
        }

        function confirm() {
            const name = input.value.trim();
            if (name) {
                onConfirm(name);
                close();
            }
        }

        function escHandler(e) {
            if (e.key === 'Escape') close();
        }

        cancelBtn.addEventListener('click', close);
        overlay.addEventListener('click', close);
        createBtn.addEventListener('click', confirm);
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') confirm();
        });
        document.addEventListener('keydown', escHandler);

        input.focus();
    }

    // ========== Построение DOM ==========
    function buildChatDom(chat, parentEl, isInFolder) {
        const el = document.createElement('a');
        el.className = 'dsf-chat-item' + (chat.active ? ' dsf-active' : '');
        el.href = chat.href || '#';
        el.innerHTML = `<span class="dsf-chat-name">${escapeHtml(chat.title)}</span>
            <button class="dsf-btn-icon dsf-btn-more" title="Действия">⋯</button>`;
        
        el.querySelector('.dsf-btn-more').addEventListener('click', (e) => {
            e.stopPropagation();
            e.preventDefault();
            showContextMenu(chat.id, e.clientX, e.clientY, isInFolder);
        });
        parentEl.appendChild(el);
    }

    function buildFolderDom(item, parentEl, depth = 0) {
        if (item.type === 'chat') {
            buildChatDom(item, parentEl, true);
            return;
        }

        const folderEl = document.createElement('div');
        folderEl.className = 'dsf-folder' + (item.collapsed ? ' dsf-collapsed' : '');
        folderEl.dataset.id = item.id;

        const titleEl = document.createElement('div');
        titleEl.className = 'dsf-folder-title';
        titleEl.style.setProperty('--dsf-folder-color', item.color || '#ADB2B8');

        titleEl.innerHTML = `
            <svg class="dsf-chevron-icon" width="14" height="14" viewBox="0 0 14 14" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M2.15137 8.5L2.57617 8.07617L5.30273 5.34863C5.55843 5.09294 5.78438 4.86618 5.98828 4.70215C6.20088 4.53117 6.44405 4.38244 6.75 4.33398C6.91565 4.30778 7.08435 4.30778 7.25 4.33398C7.55595 4.38244 7.79912 4.53117 8.01172 4.70215C8.21561 4.86618 8.44157 5.09294 8.69727 5.34863L11.4238 8.07617L11.8486 8.5L11 9.34863L10.5762 8.92383L7.84863 6.19727C7.57405 5.92269 7.40124 5.75152 7.25977 5.6377C7.12709 5.53096 7.07728 5.52187 7.0625 5.51953C7.02105 5.51297 6.97895 5.51297 6.9375 5.51953C6.92272 5.52187 6.87291 5.53096 6.74023 5.6377C6.59876 5.75152 6.42595 5.92268 6.15137 6.19727L3.42383 8.92383L3 9.34863L2.15137 8.5Z" fill="currentColor"/>
            </svg>
            <span class="dsf-folder-name">${escapeHtml(item.title)}</span>
            <div class="dsf-folder-actions">
                <button class="dsf-btn-icon dsf-edit-color-btn" title="Цвет папки">✎</button>
                <button class="dsf-btn-icon dsf-add-subfolder" title="Добавить подпапку">+</button>
                <button class="dsf-btn-icon dsf-btn-more" title="Действия">⋯</button>
            </div>
        `;

        const contentEl = document.createElement('div');
        contentEl.className = 'dsf-folder-content';
        item.children.forEach(child => buildFolderDom(child, contentEl, depth + 1));

        folderEl.appendChild(titleEl);
        folderEl.appendChild(contentEl);
        parentEl.appendChild(folderEl);

        // Шеврон
        titleEl.querySelector('.dsf-chevron-icon').addEventListener('click', (e) => {
            e.stopPropagation();
            item.collapsed = !item.collapsed;
            folderEl.classList.toggle('dsf-collapsed', item.collapsed);
            saveCurrentState();
        });

        // Добавить подпапку (модальное окно)
        titleEl.querySelector('.dsf-add-subfolder').addEventListener('click', (e) => {
            e.stopPropagation();
            if (depth >= 3) {
                alert('Максимальная глубина вложенности — 4 папки.');
                return;
            }
            showCreateFolderModal((name) => {
                item.children.push({
                    id: Date.now().toString(),
                    title: name,
                    color: '#ADB2B8',
                    savedColors: [],
                    collapsed: false,
                    children: []
                });
                renderFolders();
                saveCurrentState();
            });
        });

        // Карандаш (цвет)
        titleEl.querySelector('.dsf-edit-color-btn').addEventListener('click', (e) => {
            e.stopPropagation();
            const colorInput = document.createElement('input');
            colorInput.type = 'color';
            colorInput.value = item.color || '#ADB2B8';
            colorInput.style.position = 'absolute';
            colorInput.style.top = '100%';
            colorInput.style.left = '0';
            colorInput.style.zIndex = '9999';
            colorInput.style.visibility = 'hidden';
            document.body.appendChild(colorInput);
            colorInput.click();
            colorInput.addEventListener('input', () => {
                item.color = colorInput.value;
                titleEl.style.setProperty('--dsf-folder-color', colorInput.value);
                saveCurrentState();
            });
            colorInput.addEventListener('blur', () => {
                colorInput.remove();
                saveCurrentState();
            });
        });

        // Троеточие папки
        titleEl.querySelector('.dsf-btn-more').addEventListener('click', (e) => {
            e.stopPropagation();
            showFolderContextMenu(item.id, e.clientX, e.clientY);
        });
    }

    // ========== Контекстные меню ==========
    let contextMenuEl = null;

    function hideContextMenu() {
        if (contextMenuEl) {
            contextMenuEl.remove();
            contextMenuEl = null;
        }
    }

    function showContextMenu(chatId, x, y, isInFolder) {
        hideContextMenu();
        const menu = document.createElement('div');
        menu.className = 'dsf-context-menu';
        menu.style.position = 'fixed';
        menu.style.left = x + 'px';
        menu.style.top = y + 'px';
        menu.innerHTML = `
            <div class="dsf-context-item" data-action="move">Move to folder</div>
            <div class="dsf-context-item" data-action="delete">Remove from folder</div>
        `;
        document.body.appendChild(menu);
        contextMenuEl = menu;

        menu.querySelector('[data-action="move"]').addEventListener('click', () => {
            hideContextMenu();
            showFolderPicker(chatId);
        });

        menu.querySelector('[data-action="delete"]').addEventListener('click', () => {
            hideContextMenu();
            const item = removeItemById(chatId, demoData.root.folders);
            if (item) {
                demoData.root.chats.push(item);
                renderFolders();
                saveCurrentState();
            }
        });

        document.addEventListener('click', hideContextMenu, { once: true });
    }

    function showFolderContextMenu(folderId, x, y) {
        hideContextMenu();
        const menu = document.createElement('div');
        menu.className = 'dsf-context-menu';
        menu.style.position = 'fixed';
        menu.style.left = x + 'px';
        menu.style.top = y + 'px';
        menu.innerHTML = `
            <div class="dsf-context-item" data-action="rename">Rename</div>
            <div class="dsf-context-item" data-action="delete">Delete folder</div>
        `;
        document.body.appendChild(menu);
        contextMenuEl = menu;

        menu.querySelector('[data-action="rename"]').addEventListener('click', () => {
            hideContextMenu();
            const folder = findItemById(folderId, demoData.root.folders);
            if (folder) {
                showCreateFolderModal((newName) => {
                    folder.title = newName;
                    renderFolders();
                    saveCurrentState();
                });
            }
        });

        menu.querySelector('[data-action="delete"]').addEventListener('click', () => {
            hideContextMenu();
            if (confirm('Удалить папку и все её содержимое?')) {
                removeItemById(folderId, demoData.root.folders);
                renderFolders();
                saveCurrentState();
            }
        });

        document.addEventListener('click', hideContextMenu, { once: true });
    }

    function showFolderPicker(chatId) {
        const picker = document.createElement('div');
        picker.className = 'dsf-folder-picker';
        picker.innerHTML = '<div class="dsf-picker-title">Выберите папку</div>';
        const list = document.createElement('div');
        list.className = 'dsf-picker-list';

        const rootOption = document.createElement('div');
        rootOption.className = 'dsf-picker-item';
        rootOption.textContent = '📁 Корень (без папки)';
        rootOption.addEventListener('click', () => {
            let item = removeItemById(chatId, demoData.root.folders);
            if (!item) {
                const idx = demoData.root.chats.findIndex(c => c.id === chatId);
                if (idx !== -1) {
                    item = demoData.root.chats.splice(idx, 1)[0];
                }
            }
            if (item) {
                demoData.root.chats.push(item);
            }
            renderFolders();
            saveCurrentState();
            picker.remove();
        });
        list.appendChild(rootOption);

        function addFolderOptions(folders, indent = '') {
            folders.forEach(f => {
                if (!f.children) f.children = [];
                const option = document.createElement('div');
                option.className = 'dsf-picker-item';
                option.textContent = indent + '📁 ' + f.title;
                option.addEventListener('click', () => {
                    let item = removeItemById(chatId, demoData.root.folders);
                    if (!item) {
                        const idx = demoData.root.chats.findIndex(c => c.id === chatId);
                        if (idx !== -1) {
                            item = demoData.root.chats.splice(idx, 1)[0];
                        }
                    }
                    if (item) {
                        addItemToFolder(f.id, item, demoData.root.folders);
                    }
                    renderFolders();
                    saveCurrentState();
                    picker.remove();
                });
                list.appendChild(option);
                if (f.children.length > 0) {
                    addFolderOptions(f.children, indent + '  ');
                }
            });
        }
        addFolderOptions(demoData.root.folders);
        picker.appendChild(list);
        picker.style.position = 'fixed';
        picker.style.left = '50%';
        picker.style.top = '50%';
        picker.style.transform = 'translate(-50%, -50%)';
        picker.style.zIndex = '10000';
        document.body.appendChild(picker);

        picker.addEventListener('click', (e) => e.stopPropagation());
        document.addEventListener('click', () => picker.remove(), { once: true });
    }

    // ========== Сбор данных из оригинального Pinned (только при первом запуске) ==========
    function collectRealPinnedChats() {
        const container = getChatContainer();
        if (!container) return;
        const pinnedHeader = getPinnedHeader();
        if (!pinnedHeader) return;

        demoData.root.chats = [];
        let nextEl = pinnedHeader.nextElementSibling;
        while (nextEl) {
            if (nextEl.tagName === 'A' || nextEl.querySelector('a')) {
                const link = nextEl.tagName === 'A' ? nextEl : nextEl.querySelector('a');
                const title = (link.textContent || '').trim() || 'Чат';
                const href = link.getAttribute('href') || '#';
                // Явно преобразуем в строки, чтобы избежать Xray-оберток
                demoData.root.chats.push({
                    id: 'real_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9),
                    title: String(title),
                    href: String(href),
                    active: false
                });
            } else if (nextEl.textContent.trim().length > 0) {
                const link = nextEl.querySelector('a[href^="/a/chat/s/"]');
                if (link) {
                    const title = (link.textContent || '').trim() || 'Чат';
                    const href = link.getAttribute('href') || '#';
                    demoData.root.chats.push({
                        id: 'real_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9),
                        title: String(title),
                        href: String(href),
                        active: false
                    });
                } else {
                    break;
                }
            }
            nextEl = nextEl.nextElementSibling;
        }
        // Дополнительная очистка: превращаем весь массив в чистый JSON
        demoData.root.chats = JSON.parse(JSON.stringify(demoData.root.chats));
    }

    function saveCurrentState() {
        try {
            saveState(demoData);
        } catch (e) {
            console.error('[DSF] Save error:', e);
        }
    }

    // ========== Рендеринг ==========
    async function renderFolders() {
        if (isRendering) return;
        isRendering = true;
        try {
            if (containerObserver) containerObserver.disconnect();

            const container = getChatContainer();
            const pinnedHeader = getPinnedHeader();

            if (!container || !pinnedHeader) {
                const ourBlock = document.getElementById('dsf-folders-container');
                if (ourBlock) ourBlock.remove();
                return;
            }

            const oldRoot = document.getElementById('dsf-folders-container');
            if (oldRoot) oldRoot.remove();

            const rootContainer = document.createElement('div');
            rootContainer.id = 'dsf-folders-container';

            const foldersHeader = document.createElement('div');
            foldersHeader.className = 'dsf-root-folder-header';
            foldersHeader.innerHTML = `
                <span class="dsf-header-title">Folders</span>
                <button class="dsf-btn-icon dsf-add-root-folder" title="Добавить папку">
                    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
                        <path d="M7.34473 4.93945V7.34961H4.93945V8.65039H7.34473V11.0605H8.64551V8.65039H11.0605V7.34961H8.64551V4.93945H7.34473Z" fill="currentColor"/>
                    </svg>
                </button>
                <svg class="dsf-root-chevron" id="dsf-folders-chevron" width="14" height="14" viewBox="0 0 14 14" fill="none" xmlns="http://www.w3.org/2000/svg">
                    <path d="M2.15137 8.5L2.57617 8.07617L5.30273 5.34863C5.55843 5.09294 5.78438 4.86618 5.98828 4.70215C6.20088 4.53117 6.44405 4.38244 6.75 4.33398C6.91565 4.30778 7.08435 4.30778 7.25 4.33398C7.55595 4.38244 7.79912 4.53117 8.01172 4.70215C8.21561 4.86618 8.44157 5.09294 8.69727 5.34863L11.4238 8.07617L11.8486 8.5L11 9.34863L10.5762 8.92383L7.84863 6.19727C7.57405 5.92269 7.40124 5.75152 7.25977 5.6377C7.12709 5.53096 7.07728 5.52187 7.0625 5.51953C7.02105 5.51297 6.97895 5.51297 6.9375 5.51953C6.92272 5.52187 6.87291 5.53096 6.74023 5.6377C6.59876 5.75152 6.42595 5.92268 6.15137 6.19727L3.42383 8.92383L3 9.34863L2.15137 8.5Z" fill="currentColor"/>
                </svg>
            `;

            const treeContainer = document.createElement('div');
            treeContainer.id = 'dsf-folder-tree';
            treeContainer.className = 'dsf-folder-tree';
            demoData.root.folders.forEach(folder => buildFolderDom(folder, treeContainer, 0));

            let isFoldersVisible = true;
            const foldersTitleSpan = foldersHeader.querySelector('.dsf-header-title');

            function updateFoldersTitle() {
                foldersTitleSpan.textContent = isFoldersVisible ? 'Folders' : `Folders ${demoData.root.folders.length}`;
            }

            foldersHeader.querySelector('#dsf-folders-chevron').addEventListener('click', (e) => {
                e.stopPropagation();
                isFoldersVisible = !isFoldersVisible;
                treeContainer.style.display = isFoldersVisible ? '' : 'none';
                foldersHeader.classList.toggle('dsf-collapsed', !isFoldersVisible);
                updateFoldersTitle();
            });

            foldersHeader.querySelector('.dsf-add-root-folder').addEventListener('click', (e) => {
                e.stopPropagation();
                showCreateFolderModal((name) => {
                    demoData.root.folders.push({
                        id: Date.now().toString(),
                        title: name,
                        color: '#ADB2B8',
                        savedColors: [],
                        collapsed: false,
                        children: []
                    });
                    renderFolders();
                    saveCurrentState();
                });
            });

            rootContainer.appendChild(foldersHeader);
            rootContainer.appendChild(treeContainer);

            if (pinnedHeader.parentNode) {
                pinnedHeader.parentNode.insertBefore(rootContainer, pinnedHeader);
            } else {
                container.prepend(rootContainer);
            }
        } catch (err) {
            console.error('[DSF] Render error:', err);
        } finally {
            isRendering = false;
            startObserving();
        }
    }

    function startObserving() {
        if (containerObserver) containerObserver.disconnect();

        containerObserver = new MutationObserver(() => {
            const pinnedHeader = getPinnedHeader();
            const ourBlock = document.getElementById('dsf-folders-container');

            if (!pinnedHeader && ourBlock) {
                ourBlock.remove();
                return;
            }

            if (pinnedHeader && !ourBlock) {
                renderFolders();
            }
        });

        containerObserver.observe(document.body, {
            childList: true,
            subtree: true
        });
    }

    async function init() {
        await openDB();
        const saved = await loadState();
        if (saved) {
            // Гарантируем, что данные — чистый объект без Xray-оберток
            demoData = JSON.parse(JSON.stringify(saved));
        } else {
            collectRealPinnedChats();
            saveCurrentState();
        }
        const pinnedHeader = getPinnedHeader();
        if (pinnedHeader) {
            renderFolders();
        }
        startObserving();
    }

    if (document.readyState === 'complete' || document.readyState === 'interactive') {
        init();
    } else {
        window.addEventListener('DOMContentLoaded', init);
    }
})();