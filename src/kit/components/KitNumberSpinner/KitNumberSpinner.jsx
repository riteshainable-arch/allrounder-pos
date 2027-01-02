import * as React from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import FormControl from '@mui/material/FormControl';
import OutlinedInput from '@mui/material/OutlinedInput';
import AddIcon from '@mui/icons-material/Add';
import RemoveIcon from '@mui/icons-material/Remove';

const NumberSpinner = React.forwardRef(({
    id: idProp,
    label,
    error,
    size = "medium",
    value,
    min = 0,
    max,
    step = 1,
    onValueChange,
    onFocus,
    onKeyDown,
    disabled = false,
    autoFocus = false,
    hideButtons = false,
    ...other
}, ref) => {
    const id = idProp || React.useId();
    const parsedValue = Number(value);
    const numericValue = Number.isFinite(parsedValue) ? parsedValue : min;
    const inputRef = React.useRef(null);
    const focusedRef = React.useRef(false);
    const [draft, setDraft] = React.useState(null);
    React.useImperativeHandle(ref, () => ({
        focus() {
            inputRef.current?.focus();
            inputRef.current?.select();
        }
    }));
    const safeStep = Number(step) > 0 ? Number(step) : 1;
    const allowDecimal = safeStep < 1;

    const clampValue = (nextValue) => {
        const parsed = Number(nextValue);
        let safeValue = Number.isFinite(parsed) ? parsed : min;
        safeValue = Math.max(min, safeValue);
        if (Number.isFinite(max)) {
            safeValue = Math.min(max, safeValue);
        }
        // Snap to the step grid. step=1 → whole pcs only; step=0.001 → loose kg decimals.
        safeValue = Math.round(safeValue / safeStep) * safeStep;
        if (safeStep < 1) {
            safeValue = Math.round(safeValue * 1000) / 1000;
        } else {
            safeValue = Math.round(safeValue);
        }
        if (Number.isFinite(max)) {
            safeValue = Math.min(max, safeValue);
        }
        safeValue = Math.max(min, safeValue);
        return safeValue;
    };

    const commitValue = (nextValue, action = "input") => {
        if (!onValueChange) return;
        const parsed = Number(nextValue);
        if (!Number.isFinite(parsed)) return;
        onValueChange(clampValue(parsed), action);
    };

    const isDraftAllowed = (raw) => {
        if (raw === "") return true;
        return allowDecimal ? /^\d*\.?\d*$/.test(raw) : /^\d*$/.test(raw);
    };

    const canCommitDraft = (raw) => {
        if (raw === "" || raw === "." || raw.endsWith(".")) return false;
        const parsed = Number(raw);
        return Number.isFinite(parsed) && parsed >= min;
    };

    const handleIncrement = () => {
        if (disabled) return;
        onFocus?.();
        setDraft(null);
        commitValue(numericValue + (allowDecimal ? 1 : safeStep), "increment");
    };

    const handleDecrement = () => {
        if (disabled) return;
        onFocus?.();
        setDraft(null);
        commitValue(numericValue - (allowDecimal ? 1 : safeStep), "decrement");
    };

    React.useEffect(() => {
        if (!focusedRef.current) setDraft(null);
    }, [value]);

    React.useEffect(() => {
        if (autoFocus) {
            requestAnimationFrame(() => {
                inputRef.current?.focus();
                inputRef.current?.select();
            });
        }
    }, [autoFocus]);

    return (
        <FormControl
            data-pos-qty="true"
            size={size}
            disabled={disabled}
            error={error}
            variant="outlined"
            sx={{
                '& .MuiButton-root': {
                    borderColor: 'divider',
                    minWidth: 0,
                    bgcolor: 'action.hover',
                    '&:not(.Mui-disabled)': {
                        color: 'text.primary',
                    },
                },
            }}
        >
            <Box sx={{ display: 'flex', alignItems: 'center' }}>
                {!hideButtons && (
                <Button
                    variant="outlined"
                    aria-label="Decrease"
                    size={size}
                    tabIndex={-1}
                    onClick={handleDecrement}
                    disabled={disabled || numericValue <= min}
                    sx={{
                        borderTopRightRadius: 0,
                        borderBottomRightRadius: 0,
                        borderRight: '0px',
                        '&.Mui-disabled': {
                            borderRight: '0px',
                        },
                        minWidth: size === 'small' ? 28 : 36,
                        width: size === 'small' ? 28 : 36,
                        height: size === 'small' ? 28 : 40,
                        padding: 0,
                    }}
                >
                    <RemoveIcon fontSize={size} />
                </Button>
                )}

                <OutlinedInput
                    inputRef={inputRef}
                    id={id}
                    value={draft !== null ? draft : String(numericValue)}
                    type="text"
                    inputProps={{
                        inputMode: allowDecimal ? 'decimal' : 'numeric',
                        min,
                        max,
                        step: safeStep,
                    }}
                    onFocus={(event) => {
                        focusedRef.current = true;
                        setDraft(String(numericValue));
                        event.target.select();
                        onFocus?.(event);
                    }}
                    onBlur={() => {
                        focusedRef.current = false;
                        if (draft !== null && canCommitDraft(draft)) {
                            commitValue(draft, "input");
                        }
                        setDraft(null);
                    }}
                    onKeyDown={(event) => {
                        if (event.key === "Enter" && draft !== null && canCommitDraft(draft)) {
                            commitValue(draft, "input");
                            setDraft(null);
                        }
                        onKeyDown?.(event);
                    }}
                    onChange={(event) => {
                        const raw = event.target.value;
                        if (!isDraftAllowed(raw)) return;
                        setDraft(raw);
                        if (canCommitDraft(raw)) {
                            commitValue(raw, "input");
                        }
                    }}
                    disabled={disabled}
                    sx={{
                        pr: 0,
                        borderRadius: hideButtons ? 1 : 0,
                        flex: 1,
                        height: size === 'small' ? 28 : 40,
                        '& input': {
                            width: size === 'small' ? 46 : 56,
                            padding: size === 'small' ? '4px 6px' : '8px 10px',
                            textAlign: 'center',
                            MozAppearance: 'textfield',
                            '&::-webkit-outer-spin-button, &::-webkit-inner-spin-button': {
                                WebkitAppearance: 'none',
                                margin: 0,
                            },
                        },
                    }}
                />

                {!hideButtons && (
                <Button
                    variant="outlined"
                    aria-label="Increase"
                    size={size}
                    tabIndex={-1}
                    onClick={handleIncrement}
                    disabled={disabled || (Number.isFinite(max) && numericValue >= max)}
                    sx={{
                        borderTopLeftRadius: 0,
                        borderBottomLeftRadius: 0,
                        borderLeft: '0px',
                        '&.Mui-disabled': {
                            borderLeft: '0px',
                        },
                        minWidth: size === 'small' ? 28 : 36,
                        width: size === 'small' ? 28 : 36,
                        height: size === 'small' ? 28 : 40,
                        padding: 0,
                    }}
                >
                    <AddIcon fontSize={size} />
                </Button>
                )}
            </Box>
        </FormControl>
    );
})

export default NumberSpinner
