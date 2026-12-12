/** An error with Cancel and Try again, as Settings' setup steps show it. */
export function Failed({
    message,
    onCancel,
    onRetry,
}: {
    message: string;
    onCancel: () => void;
    onRetry: () => void;
}) {
    return (
        <>
            <p class="error">{message}</p>
            <div class="buttons">
                <button onClick={onCancel}>Cancel</button>
                <button class="primary" onClick={onRetry}>
                    Try again
                </button>
            </div>
        </>
    );
}
