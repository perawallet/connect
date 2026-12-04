import jsQR from 'jsqr'
import { PNG } from 'pngjs'

import { type Page } from '@playwright/test'

import { EXTENSION_ACCOUNT, expect, test } from './fixtures'

function decodeQrCode(png: Buffer) {
    const image = PNG.sync.read(png)

    return jsQR(new Uint8ClampedArray(image.data), image.width, image.height)
        ?.data
}

// Measured rather than checked with toBeVisible: a collapsed panel clips its
// content with overflow, which Playwright still counts as visible.
async function panelHeight(dapp: Page, optionId: string) {
    const box = await dapp
        .locator(`#${optionId} .pera-wallet-accordion-item__content`)
        .boundingBox()

    return box?.height ?? 0
}

// What the Pera extension does on dApps whose modal shows no extension option:
// it adds its own option first, expanded, and collapses the rest.
function addOptionLikeThePeraExtension(dapp: Page) {
    return dapp.evaluate(() => {
        const options = document
            .querySelector('pera-wallet-connect-modal')
            ?.shadowRoot?.querySelector('pera-wallet-modal-desktop-mode')
            ?.shadowRoot?.querySelector(
                '.pera-wallet-connect-modal-desktop-mode__default-view',
            )

        if (!options) throw new Error('connect options not rendered')

        const option = document.createElement('div')

        option.id = 'added-option'
        option.className =
            'pera-wallet-accordion-item pera-wallet-accordion-item--active'
        option.innerHTML = `
            <a class="pera-wallet-accordion-toggle">
                <button class="pera-wallet-accordion-toggle__button"></button>
                Connect With Pera Extension
            </a>
            <div class="pera-wallet-accordion-item__content"><p>Added</p></div>`

        options
            .querySelectorAll('.pera-wallet-accordion-item--active')
            .forEach(item =>
                item.classList.remove('pera-wallet-accordion-item--active'),
            )
        options.prepend(option)
    })
}

test.describe('connect()', () => {
    test('renders the WalletConnect pairing URI as a scannable QR code', async ({
        dapp,
    }) => {
        await dapp.evaluate(() => {
            void new window.PeraWalletConnect().connect().catch(() => {})
        })

        const uri = await dapp
            .locator('pera-wallet-connect-modal')
            .getAttribute('uri')
        const qrCode = dapp.locator(
            '#pera-wallet-connect-modal-connect-qr-code',
        )

        await expect(qrCode.locator('svg')).toBeVisible()
        expect(uri).toMatch(/^wc:.+@1\?bridge=.+&key=.+&algorand=true$/)
        expect(decodeQrCode(await qrCode.screenshot())).toBe(uri)
    })

    test('rejects with CONNECT_MODAL_CLOSED when the user closes the modal', async ({
        dapp,
    }) => {
        const outcome = dapp.evaluate(() =>
            new window.PeraWalletConnect().connect().then(
                accounts => ({ accounts }),
                (error: { data?: { type?: string } }) => ({
                    type: error.data?.type,
                }),
            ),
        )

        await dapp.locator('#pera-wallet-modal-header-close-button').click()

        expect(await outcome).toEqual({ type: 'CONNECT_MODAL_CLOSED' })
        await expect(
            dapp.locator('#pera-wallet-connect-modal-wrapper'),
        ).toHaveCount(0)
    })

    test('connects through the extension inside the user’s click', async ({
        dapp,
    }) => {
        await dapp.evaluate(account => {
            // Like the real extension, a first-time connect needs transient
            // user activation, which a real browser only grants inside the
            // click; awaiting anything before calling it would lose it.
            const provider = Object.freeze({
                version: '1',
                connect: () =>
                    navigator.userActivation.isActive
                        ? Promise.resolve({
                              accounts: [{ address: account, name: 'E2E' }],
                              network: 'testnet',
                          })
                        : Promise.reject(
                              Object.assign(new Error('no user activation'), {
                                  name: 'PeraProviderError',
                                  code: 4100,
                              }),
                          ),
                disconnect: () => Promise.resolve(),
                getAddresses: () => Promise.resolve([]),
                signTransactions: () => Promise.reject(new Error('unused')),
                signData: () => Promise.reject(new Error('unused')),
                on: () => () => {},
            })

            Object.defineProperty(window, 'pera', { value: provider })
        }, EXTENSION_ACCOUNT)

        const outcome = dapp.evaluate(() => {
            const pera = new window.PeraWalletConnect()

            return pera.connect().then(accounts => ({
                accounts,
                platform: pera.platform,
            }))
        })

        await dapp
            .locator('#pera-wallet-connect-extension-launch-button')
            .click()

        expect(await outcome).toEqual({
            accounts: [EXTENSION_ACCOUNT],
            platform: 'extension',
        })
    })

    test.describe('with Pera Web turned off in the config', () => {
        test('keeps Pera Mobile open when it is the only option', async ({
            dapp,
        }) => {
            await dapp.evaluate(() => {
                void new window.PeraWalletConnect().connect().catch(() => {})
            })

            await expect
                .poll(() => panelHeight(dapp, 'mobile-wallet-option'))
                .toBeGreaterThan(0)
        })

        test('keeps only the selected option open when the Pera extension adds one', async ({
            dapp,
        }) => {
            await dapp.evaluate(() => {
                void new window.PeraWalletConnect().connect().catch(() => {})
            })
            await expect(
                dapp.locator('#pera-wallet-connect-modal-connect-qr-code svg'),
            ).toBeAttached()

            await addOptionLikeThePeraExtension(dapp)

            await expect
                .poll(() => panelHeight(dapp, 'mobile-wallet-option'))
                .toBe(0)
            expect(await panelHeight(dapp, 'added-option')).toBeGreaterThan(0)

            await dapp
                .locator(
                    '#mobile-wallet-option .pera-wallet-accordion-toggle__button',
                )
                .click()

            await expect.poll(() => panelHeight(dapp, 'added-option')).toBe(0)
            expect(
                await panelHeight(dapp, 'mobile-wallet-option'),
            ).toBeGreaterThan(0)
        })

        test('fits all of Pera Mobile in its panel when opened next to another option', async ({
            dapp,
        }) => {
            await dapp.evaluate(() => {
                void new window.PeraWalletConnect().connect().catch(() => {})
            })
            await expect(
                dapp.locator('#pera-wallet-connect-modal-connect-qr-code svg'),
            ).toBeAttached()
            await addOptionLikeThePeraExtension(dapp)

            await dapp
                .locator(
                    '#mobile-wallet-option .pera-wallet-accordion-toggle__button',
                )
                .click()

            const panel = dapp.locator(
                '#mobile-wallet-option .pera-wallet-accordion-item__content',
            )
            const downloadButton = dapp.locator(
                '#pera-wallet-connect-modal-desktop-mode-download-pera-button',
            )

            await expect
                .poll(async () => {
                    const [panelBox, buttonBox] = await Promise.all([
                        panel.boundingBox(),
                        downloadButton.boundingBox(),
                    ])

                    return panelBox && buttonBox
                        ? panelBox.y +
                              panelBox.height -
                              (buttonBox.y + buttonBox.height)
                        : -1
                })
                .toBeGreaterThanOrEqual(0)
        })

        test('opens only its own extension option when the extension is installed', async ({
            dapp,
        }) => {
            await dapp.evaluate(() => {
                const provider = Object.freeze({
                    version: '1',
                    connect: () => new Promise(() => {}),
                    disconnect: () => Promise.resolve(),
                    getAddresses: () => Promise.resolve([]),
                    signTransactions: () => Promise.reject(new Error('unused')),
                    signData: () => Promise.reject(new Error('unused')),
                    on: () => () => {},
                })

                Object.defineProperty(window, 'pera', { value: provider })
                void new window.PeraWalletConnect().connect().catch(() => {})
            })

            await expect
                .poll(() => panelHeight(dapp, 'extension-wallet-option'))
                .toBeGreaterThan(0)
            expect(await panelHeight(dapp, 'mobile-wallet-option')).toBe(0)
        })
    })
})
