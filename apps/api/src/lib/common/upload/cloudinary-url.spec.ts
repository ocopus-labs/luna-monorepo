import { avatarPublicIdFromUrl } from './cloudinary-url';

/** Compliance PR-1: erasure deletes our avatar asset, and nothing else. */
describe('avatarPublicIdFromUrl', () => {
  it('reads the public id of an avatar upload', () => {
    expect(
      avatarPublicIdFromUrl(
        'https://res.cloudinary.com/luna/image/upload/v1712345678/avatars/abc_123.jpg',
        'luna',
      ),
    ).toBe('avatars/abc_123');
    expect(
      avatarPublicIdFromUrl(
        'https://res.cloudinary.com/luna/image/upload/c_limit,w_512/v1/avatars/x-y.webp',
      ),
    ).toBe('avatars/x-y');
  });

  it('refuses other clouds, folders, hosts and junk', () => {
    const own = 'https://res.cloudinary.com/luna/image/upload/v1/avatars/a.jpg';
    expect(avatarPublicIdFromUrl(own, 'other')).toBeNull();
    expect(
      avatarPublicIdFromUrl(
        'https://res.cloudinary.com/luna/image/upload/v1/catalog-images/a.jpg',
      ),
    ).toBeNull();
    expect(
      avatarPublicIdFromUrl('https://lh3.googleusercontent.com/a/photo.jpg'),
    ).toBeNull();
    expect(avatarPublicIdFromUrl('not a url')).toBeNull();
    expect(
      avatarPublicIdFromUrl(
        'https://res.cloudinary.com/luna/video/upload/v1/avatars/a.mp4',
      ),
    ).toBeNull();
  });
});
