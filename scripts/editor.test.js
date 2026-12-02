const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { readFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const script = new vm.Script(readFileSync(path.join(__dirname, '../script.js'), 'utf8'));

// 运行插件脚本，临时目录使用真实文件系统。桌面宿主、控件与图像编码由测试提供。
async function editor(t) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'eagle-emoji-test-'));
    t.after(() => fs.rm(directory, {recursive: true, force: true}));
    const messages = [];
    const draws = [];
    const ids = new Map();
    function element(id) {
        if (!ids.has(id)) ids.set(id, {
            value: '', classList: {toggle() {}}, querySelectorAll: () => [],
            removeAttribute() {}, getContext: () => ctx
        });
        return ids.get(id);
    }
    const ctx = {
        clearRect: () => draws.push('清空'),
        fillRect: () => draws.push(ctx.fillStyle),
        drawImage: image => draws.push(image)
    };
    const canvas = {
        getContext: () => ctx,
        toBlob(callback) { callback(new Blob(['贴图'])); }
    };
    const original = {id: '原图', name: '样图', filePath: '/样图.png'};
    const api = {onPluginCreate() {}, item: {}};
    const sandbox = vm.createContext({
        require: key => key === 'os' ? {tmpdir: () => directory} : require(key),
        Buffer, console: {error() {}, warn() {}}, clearTimeout, setTimeout,
        alert: message => messages.push(message), window: {close() {}}, eagle: api,
        document: {getElementById: element, createElement: () => canvas, querySelector: element},
        original, cropped: {}
    });
    script.runInContext(sandbox);
    const run = code => vm.runInContext(code, sandbox);
    run('selectedItems = [original]; activeItemIndex = 0; cropper = {getCroppedCanvas: () => cropped}');
    element('export-format').value = 'image/png';
    element('max-file-size').value = '500';
    element('jpeg-quality').value = '90';
    element('tags').value = ' 中文， Emoji , ';
    element('folder-id').value = ' 目标 ';
    return {directory, element, run, api, original, messages, draws, sandbox, canvas};
}

test('JPG 白底在原图下方，PNG 保留透明，编辑文字复用裁剪底图', async t => {
    const {run, draws, sandbox, element} = await editor(t);
    let crops = 0;
    sandbox.crop = () => { crops++; return sandbox.cropped; };
    run('cropper.getCroppedCanvas = crop');
    run("renderSticker(elements.previewCanvas, 'image/jpeg')");
    run("renderSticker(elements.previewCanvas, 'image/png')");
    const art = element('text-art');
    assert.deepEqual(draws, ['#ffffff', sandbox.cropped, art, '清空', sandbox.cropped, art]);
    assert.equal(crops, 1);
});

test('导入失败可重试，确认新 ID 后才回收，回收失败后的重复提交被拦截', async t => {
    const {run, original, element, api, messages, directory} = await editor(t);
    element('delete-original').checked = true;
    let imports = 0;
    let trash = 0;
    api.item.addFromPath = async (file, options) => {
        assert.equal(await fs.readFile(file, 'utf8'), '贴图');
        assert.deepEqual(JSON.parse(JSON.stringify(options)), {
            name: '样图_表情包', tags: ['中文', 'Emoji'], folders: ['目标']
        });
        imports++;
        if (imports === 1) throw new Error('导入中断');
        return imports === 2 ? '' : '新素材';
    };
    original.moveToTrash = async () => { trash++; return false; };
    for (const message of [/导入中断/, /未返回新素材 ID/]) {
        await run('handleSaveAndNext()');
        assert.match(messages.at(-1), message);
        assert.equal(trash, 0);
        assert.equal(run('completedIndexes.size'), 0);
        assert.deepEqual(await fs.readdir(directory), []);
    }
    await Promise.all([run('handleSaveAndNext()'), run('handleSaveAndNext()')]);
    await run('handleSaveAndNext()');
    assert.equal(imports, 3);
    assert.equal(trash, 1);
    assert.equal(run('completedIndexes.size'), 1);
    assert.equal(element('next-btn').disabled, true);
    assert.ok(messages.some(message => message.includes('已成功导入，但原图未能移入回收站')));
    assert.deepEqual(await fs.readdir(directory), []);
});

test('关闭回收选项时保留原图，兼容回收成功时返回空值的宿主', async t => {
    const {run, original, element, api} = await editor(t);
    api.item.addFromPath = async () => '新素材';
    let trash = 0;
    original.moveToTrash = async () => { trash++; };
    assert.equal((await run('processAndSave()')).warning, undefined);
    assert.equal(trash, 0);
    element('delete-original').checked = true;
    assert.equal((await run('processAndSave()')).warning, undefined);
    assert.equal(trash, 1);
});

test('PNG 超限在导入前被拦截，JPG 逐级压缩到上限或最低质量', async t => {
    const {canvas, run, element, directory, api, messages} = await editor(t);
    let imports = 0;
    api.item.addFromPath = async () => { imports++; return '新素材'; };
    const qualities = [];
    canvas.toBlob = (callback, format, quality) => {
        qualities.push(quality);
        const bytes = format === 'image/png' ? 60000 : Math.round(quality * 64000);
        callback(new Blob([new Uint8Array(bytes)]));
    };
    element('max-file-size').value = '50';
    await run('handleSaveAndNext()');
    assert.match(messages.at(-1), /超过设定上限/);
    assert.equal(imports, 0);
    assert.deepEqual(await fs.readdir(directory), []);
    element('export-format').value = 'image/jpeg';
    await run('handleSaveAndNext()');
    assert.equal(imports, 1);
    assert.deepEqual(qualities, [undefined, 0.9, 0.85, 0.8]);
    await assert.rejects(run("encodeWithSizeLimit(document.createElement('canvas'), 'image/jpeg', 1)"), /超过设定上限/);
    assert.equal(qualities.at(-1), 0.4);
});

test('从队尾保存后回到待办项，已跳过和已导入的项目不会重复处理', async t => {
    const {run} = await editor(t);
    run('selectedItems = [original, original, original, original]; currentIndex = 3; completedIndexes.add(0); skippedIndexes.add(1)');
    assert.equal(run('nextPendingIndex()'), 2);
    run('completedIndexes.add(2)');
    assert.equal(run('nextPendingIndex()'), -1);
});

test('快速切图后只接受最新的就绪事件，未就绪的裁剪器不会覆盖已存的旋转', async t => {
    const {run, element, sandbox} = await editor(t);
    const croppers = [];
    sandbox.Cropper = class {
        constructor(image, options) {
            this.options = options;
            croppers.push(this);
        }
        getData() { return {rotate: 90}; }
        getCropBoxData() { return {left: 0, top: 0, width: 300, height: 300}; }
        destroy() {}
    };
    element('image-to-crop').decode = async () => {};
    element('text-overlay').style = {};
    run('selectedItems = [original, original]; cropper = null; activeItemIndex = -1');
    await run('showItem(0)');
    croppers[0].options.ready();
    await run('showItem(1)');
    run('setProcessing(false)');
    assert.equal(element('next-btn').disabled, true);
    await run('showItem(0)');
    croppers[1].options.ready();
    assert.equal(element('next-btn').disabled, true);
    assert.equal(croppers[2].options.data.rotate, 90);
    croppers[2].options.ready();
    assert.equal(element('next-btn').disabled, false);
    run('destroyCropper()');
});

test('换行保留空行和组合 Emoji', async t => {
    const {run} = await editor(t);
    const lines = run("wrapCanvasText({measureText: text => ({width: text.length})}, 'A👩‍💻B\\n\\nC', 2)");
    assert.deepEqual(Array.from(lines), ['A', '👩‍💻', 'B', '', 'C']);
});
