"""Run against the compiled app, with its local server on port 4003.

Requires Python Playwright and Chromium. Set TRADELAB_TEST_CHROMIUM for a
system Chromium, and TRADELAB_TEST_ADMIN_PASSWORD if the local server overrides it.
"""
import json
import os
import re

from playwright.sync_api import expect, sync_playwright

ORIGIN = "http://127.0.0.1:4003"


def route_http(route):
    url = route.request.url
    if url.startswith(ORIGIN + "/"):
        route.continue_()
    elif url.startswith("https://fonts.googleapis.com/"):
        route.fulfill(content_type="text/css", body="")
    else:
        route.abort()


def mock_market(socket):
    def respond(raw):
        request = json.loads(raw)
        kind = next(key for key in request if key not in ("req_id", "passthrough", "subscribe"))
        payload = {
            "active_symbols": [{
                "symbol": "R_100", "display_name": "Volatility 100 Index",
                "market": "synthetic_index", "market_display_name": "Derived",
                "submarket": "random_index", "submarket_display_name": "Continuous Indices",
                "exchange_is_open": 1, "is_trading_suspended": 0, "pip": 0.01,
            }],
            "trading_times": {"markets": []},
            "contracts_for": {"available": []},
            "time": 1700000000,
        }
        response = {"req_id": request.get("req_id"), "echo_req": request, "msg_type": kind}
        if kind == "ticks_history":
            response.update(msg_type="history", history={"times": [1700000000], "prices": [100]}, pip_size=2)
        elif kind == "ticks":
            response.update(
                msg_type="tick", tick={"quote": 100, "epoch": 1700000000, "symbol": request["ticks"], "pip_size": 2},
                subscription={"id": "editor-test-ticks"},
            )
        else:
            response[kind] = payload.get(kind, 1)
        socket.send(json.dumps(response))

    socket.on_message(respond)


def sign_in(context):
    api = context.request
    password = os.getenv("TRADELAB_TEST_ADMIN_PASSWORD", "admin123")
    assert api.post(f"{ORIGIN}/api/admin/login", data={"password": password}).ok
    account = api.post(f"{ORIGIN}/api/admin/accounts", data={"name": "Editor Test", "phone": "2025550113"})
    assert account.ok
    assert api.post(f"{ORIGIN}/api/auth/redeem", data={"code": account.json()["account"]["code"]}).ok


def test_device(browser, device, mobile):
    context = browser.new_context(**device)
    context.route("**/*", route_http)
    context.route_web_socket(re.compile(r"^wss://"), mock_market)
    sign_in(context)
    page = context.new_page()
    native_dialogs = []
    page.on("dialog", lambda dialog: (native_dialogs.append(dialog.type), dialog.dismiss()))

    page.goto(f"{ORIGIN}/dashboard/home", wait_until="domcontentloaded")
    page.locator(".dd-m-bell" if mobile else "#bellToggle").first.click()
    panel = page.locator("#notifPanel" if mobile else "#ddNotif")
    expect(panel.get_by_text("Resultado del bot (móvil)", exact=True)).to_be_visible()
    expect(panel.get_by_text("Ventana de edición", exact=False)).to_have_count(0)
    expect(panel.get_by_text("Personalización de ventanas", exact=True)).to_have_count(0)

    page.goto(f"{ORIGIN}/#bot_builder", wait_until="domcontentloaded")
    page.wait_for_function("window.Blockly?.derivWorkspace?.rendered")
    page.locator(".tour-dialog").get_by_role("button", name="Skip").click()
    page.evaluate("""() => {
        const block = Blockly.derivWorkspace.newBlock('math_number');
        block.initSvg();
        block.render();
        block.setFieldValue(42, 'NUM');
        const field = block.getField('NUM');
        field.setValidator(value => value === 99 ? null : undefined);
        window.testNumber = block;
        field.showEditor_();
    }""")

    modal = page.locator("dialog.tl-editor-dialog[open]")
    inline = page.locator("#tl-builder-editor .tl-editor-inline")
    if mobile:
        expect(modal.locator(".tl-editor-title")).to_have_text("bot.deriv.me says")
        expect(modal).to_have_attribute("data-position", "center")
        field = modal.get_by_role("textbox", name="change value:", exact=True)
        expect(modal.get_by_text("change value:", exact=True)).to_be_visible()
        expect(modal.locator(".tl-editor-card")).to_have_css("background-color", "rgb(74, 73, 78)")
        expect(field).to_have_value("42")
        assert field.evaluate("(input) => input.selectionStart === 0 && input.selectionEnd === input.value.length")
        expect(field).to_have_css("border-top-width", "0px")
        expect(field).to_have_css("border-bottom-width", "2px")
        expect(field).to_have_attribute("inputmode", "decimal")
        for invalid in ("abc", "99"):
            field.fill(invalid)
            modal.get_by_role("button", name="OK", exact=True).click()
            expect(field).to_have_attribute("aria-invalid", "true")
            assert page.evaluate("testNumber.getFieldValue('NUM')") == 42
        field.fill("3,25")
        modal.get_by_role("button", name="OK", exact=True).click()
        expect(modal).to_have_count(0)
    else:
        expect(modal).to_have_count(0)
        field = page.locator(".blocklyHtmlInput")
        field.fill("3.25")
        field.press("Enter")
    assert page.evaluate("testNumber.getFieldValue('NUM')") == 3.25

    page.evaluate("testNumber.getField('NUM').showEditor_()")
    if mobile:
        modal.locator("input").fill("9")
        modal.get_by_role("button", name="Cancelar").click()
        expect(modal).to_have_count(0)
    else:
        page.locator(".blocklyHtmlInput").fill("9")
        page.locator(".blocklyHtmlInput").press("Escape")
    assert page.evaluate("testNumber.getFieldValue('NUM')") == 3.25

    page.evaluate("""() => {
        const block = Blockly.derivWorkspace.newBlock('text');
        block.initSvg();
        block.render();
        window.testText = block;
        block.getField('TEXT').showEditor_();
    }""")
    text_field = modal.locator("input") if mobile else page.locator(".blocklyHtmlInput")
    text_field.fill("Texto para la estrategia")
    text_field.press("Enter")
    page.wait_for_function("testText.getFieldValue('TEXT') === 'Texto para la estrategia'")

    page.evaluate("Blockly.Variables.createVariableButtonHandler(Blockly.derivWorkspace)")
    editor = modal if mobile else inline
    editor.locator("input").fill("Prueba editor")
    editor.get_by_role("button", name="OK" if mobile else "Aceptar", exact=True).click()
    page.wait_for_function("Blockly.derivWorkspace.getVariable('Prueba editor')")
    page.evaluate("Blockly.Variables.renameVariable(Blockly.derivWorkspace, Blockly.derivWorkspace.getVariable('Prueba editor'))")
    editor.locator("input").fill("Variable renombrada")
    editor.get_by_role("button", name="OK" if mobile else "Aceptar", exact=True).click()
    page.wait_for_function("Blockly.derivWorkspace.getVariable('Variable renombrada')")

    page.evaluate("""() => {
        const fn = Blockly.derivWorkspace.newBlock('procedures_defnoreturn');
        fn.initSvg();
        fn.render();
        window.testFunction = fn;
        fn.onAddClick();
    }""")
    editor.locator("input").fill("parametro")
    editor.get_by_role("button", name="OK" if mobile else "Aceptar", exact=True).click()
    page.wait_for_function("testFunction.arguments.includes('parametro')")

    assert page.evaluate("""() => {
        const xml = Blockly.Xml.blockToDom(testNumber);
        const copy = new Blockly.Workspace();
        try {
            return Blockly.Xml.domToBlock(xml, copy).getFieldValue('NUM');
        } finally {
            copy.dispose();
        }
    }""") == 3.25
    assert page.evaluate("""() => {
        const generator = Blockly.JavaScript.javascriptGenerator;
        const workspace = new Blockly.Workspace();
        try {
            const modern = workspace.newBlock('text_prompt_ext');
            const startsAsText = modern.outputConnection.getCheck().includes('String');
            const xml = Blockly.Xml.blockToDom(modern);
            xml.querySelector('[name=TYPE]').textContent = 'NUMBER';
            const imported = Blockly.Xml.domToBlock(xml, workspace);
            const legacy = workspace.newBlock('text_prompt');
            legacy.setFieldValue('NUMBER', 'TYPE');
            return startsAsText && imported.outputConnection.getCheck().includes('Number') &&
                generator.forBlock.text_prompt_ext(imported)[0].startsWith('parseFloat(BinaryBotPrivateInput(') &&
                generator.forBlock.text_prompt(legacy)[0].startsWith('Number(BinaryBotPrivateInput(');
        } finally {
            workspace.dispose();
        }
    }""")

    assert not native_dialogs, native_dialogs
    context.close()
    print("Android (Pixel 7 emulado)" if mobile else "Chromium de escritorio", "– OK")


if __name__ == "__main__":
    with sync_playwright() as playwright:
        chromium = playwright.chromium.launch(
            executable_path=os.getenv("TRADELAB_TEST_CHROMIUM"),
            args=["--no-proxy-server"],
        )
        test_device(chromium, {"viewport": {"width": 1440, "height": 900}}, False)
        test_device(chromium, playwright.devices["Pixel 7"], True)
        chromium.close()
