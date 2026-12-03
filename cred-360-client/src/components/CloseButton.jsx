import React, { forwardRef } from 'react';
import { RiCloseLine } from 'react-icons/ri';

// The one close button for every modal, drawer and popup panel, so they all look and line up the
// same. Styled by `.modal-close` (styles/close-button.css). Pass `className` only for extra tweaks.
const CloseButton = forwardRef(({ onClick, label = 'Close', className = '', ...rest }, ref) => (
  <button
    ref={ref}
    type="button"
    className={`modal-close ${className}`.trim()}
    onClick={onClick}
    aria-label={label}
    title={label}
    {...rest}
  >
    <RiCloseLine size={18} aria-hidden="true" />
  </button>
));

export default CloseButton;
