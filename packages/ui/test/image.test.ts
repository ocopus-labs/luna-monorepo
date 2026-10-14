import { fireEvent, render, screen } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import ImgHarness from './fixtures/ImgHarness.svelte';
import { toImageSource } from '../src/image/image-source';
import { expectAccessible } from './axe';

const TRANSFORMED =
  'https://res.cloudinary.com/c/image/upload/c_fill,g_auto,h_64,w_64/f_auto,q_auto/v1/x.jpg';
const ORIGINAL = 'https://res.cloudinary.com/c/image/upload/v1/x.jpg';

describe('Img (read-layer-brief §7.2, §7.5)', () => {
  it('renders srcset, size and CORS only for our cacheable URLs', async () => {
    render(ImgHarness, {
      props: {
        image: {
          src: TRANSFORMED,
          srcset: `${TRANSFORMED} 1x, ${TRANSFORMED.replace('64', '128')} 2x`,
          width: 64,
          height: 64,
          cacheable: true,
          original: ORIGINAL,
        },
      },
    });
    const img = screen.getByTestId('img');
    expect(img).toHaveAttribute('src', TRANSFORMED);
    expect(img.getAttribute('srcset')).toContain(' 2x');
    expect(img).toHaveAttribute('crossorigin', 'anonymous');
    expect(img).toHaveAttribute('width', '64');
    expect(img).toHaveAttribute('decoding', 'async');
    expect(img).toHaveAttribute('loading', 'lazy');
    expect(img).toHaveAttribute('alt', '');
    await expectAccessible();
  });

  it('a plain string is rendered as is, without crossorigin', () => {
    render(ImgHarness, { props: { image: 'https://lh3.googleusercontent.com/a.jpg' } });
    const img = screen.getByTestId('img');
    expect(img).toHaveAttribute('src', 'https://lh3.googleusercontent.com/a.jpg');
    expect(img).not.toHaveAttribute('crossorigin');
    expect(img).not.toHaveAttribute('srcset');
  });

  it('a failed transformed URL retries the original once, then shows the placeholder', async () => {
    const onfail = vi.fn();
    render(ImgHarness, {
      props: {
        image: { src: TRANSFORMED, srcset: `${TRANSFORMED} 1x`, original: ORIGINAL },
        onfail,
      },
    });
    await fireEvent.error(screen.getByTestId('img'));
    const retry = screen.getByTestId('img');
    expect(retry).toHaveAttribute('src', ORIGINAL);
    expect(retry).not.toHaveAttribute('srcset');
    expect(onfail).not.toHaveBeenCalled();
    await fireEvent.error(retry);
    expect(screen.queryByTestId('img')).toBeNull();
    expect(screen.getByTestId('placeholder')).toBeInTheDocument();
    expect(onfail).toHaveBeenCalledWith(TRANSFORMED);
  });

  it('no image renders the placeholder', () => {
    render(ImgHarness, { props: { image: null } });
    expect(screen.getByTestId('placeholder')).toBeInTheDocument();
    expect(toImageSource('')).toBeNull();
    expect(toImageSource({ src: '' })).toBeNull();
  });
});
