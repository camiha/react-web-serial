// NOTE: a DOMException created in another realm (an iframe, or jsdom in tests)
// does not satisfy `instanceof Error`, so fall back to duck typing on
// `message`/`name` before giving up and using the fallback message.
export const toError = (err: unknown, fallbackMessage: string): Error => {
	if (err instanceof Error) return err;
	if (
		typeof err === "object" &&
		err !== null &&
		"message" in err &&
		typeof err.message === "string"
	) {
		const error = new Error(err.message);
		if ("name" in err && typeof err.name === "string") {
			error.name = err.name;
		}
		return error;
	}
	return new Error(fallbackMessage);
};

// NOTE: requestPort() rejects with NotFoundError when the user dismisses the
// chooser without picking a device. See https://wicg.github.io/serial/#example-1
export const isUserCancelledError = (err: unknown): boolean =>
	typeof err === "object" &&
	err !== null &&
	"name" in err &&
	err.name === "NotFoundError";
